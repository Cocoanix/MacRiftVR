#import <Accelerate/Accelerate.h>
#import <Foundation/Foundation.h>
#import <CoreVideo/CVPixelBufferPool.h>


#include "macrift_web.h"
#include "common.h"
#include "driver.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <cmath>
#include <cstring>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

namespace metalvr {
namespace {

constexpr uint32_t kMaxWidth = 2688;
constexpr uint32_t kMaxHeight = 1600;
constexpr size_t kFrameHeader = 17;

bool readAll(int fd, void *data, size_t remaining) {
  auto *out = static_cast<uint8_t *>(data);
  while (remaining) {
    const ssize_t count = read(fd, out, remaining);
    if (count < 0 && errno == EINTR)
      continue;
    if (count <= 0)
      return false;
    out += count;
    remaining -= count;
  }
  return true;
}

bool reply(int fd, NSDictionary *value) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  if (!data)
    return false;
  const uint32_t size = static_cast<uint32_t>(data.length);
  for (auto [bytes, remaining] : {std::pair<const void *, size_t>{&size, sizeof(size)},
                                 {data.bytes, data.length}}) {
    const auto *out = static_cast<const uint8_t *>(bytes);
    while (remaining) {
      const ssize_t count = send(fd, out, remaining, 0);
      if (count < 0 && errno == EINTR)
        continue;
      if (count <= 0)
        return false;
      out += count;
      remaining -= count;
    }
  }
  return true;
}

template <typename T> T field(const uint8_t *bytes) {
  T value;
  std::memcpy(&value, bytes, sizeof(T));
  return value;
}

NSArray *pose(mvr_pose value) {
  const auto p = value.position;
  const auto q = value.orientation;
  return @[@(p.x), @(p.y), @(p.z), @(q.x), @(q.y), @(q.z), @(q.w)];
}

NSDictionary *sample(Driver &driver, mvr_tracking_response &state) {
  const bool ready = driver.connected();
  if (ready)
    driver.tracking(nowNs() + 16'000'000, state);
  mvr_tracking_reference refs[MVR_MAX_TRACKING_REFERENCES]{};
  const auto count = driver.trackingReferences(refs);
  bool positional = false;
  for (uint32_t i = 0; i < std::min(count, uint32_t(MVR_MAX_TRACKING_REFERENCES)); ++i)
    positional |= (refs[i].flags & MVR_REFERENCE_POSE_VALID) != 0;
  NSMutableArray *views = [NSMutableArray arrayWithCapacity:22];
  NSMutableArray *controllers = [NSMutableArray arrayWithCapacity:2];
  if (ready) {
    for (const auto &eye : state.views) {
      [views addObjectsFromArray:pose(eye.pose)];
      [views addObjectsFromArray:@[@(eye.fov.left), @(eye.fov.right), @(eye.fov.up), @(eye.fov.down)]];
    }
    for (const auto &hand : state.controllers) {
      [controllers addObject:@{
        @"flags": @(hand.flags), @"grip": pose(hand.grip), @"aim": pose(hand.aim),
        @"buttons": @(hand.buttons), @"touches": @(hand.touches), @"trigger": @(hand.trigger),
        @"squeeze": @(hand.squeeze), @"axes": @[@(hand.thumbstick_x), @(-hand.thumbstick_y)]
      }];
    }
  }
  const HeadsetDisplay display = driver.headsetDisplay();
  const auto system = driver.systemInfo();
  const bool usb_initialized = (system.flags & MVR_SYSTEM_HMD_CONNECTED) != 0;
  return @{@"ready": @(ready), @"sample": @(state.sample_id), @"views": views,
           @"usbInitialized": @(usb_initialized),
           @"display": @{@"width": @(display.width), @"height": @(display.height), @"hz": @(display.hz)},
           @"head": pose(state.head), @"controllers": controllers, @"positional": @(positional),
           @"playArea": @{@"width": @(system.play_area_width), @"depth": @(system.play_area_depth)}};
}

NSDictionary *calibration(Driver &driver) {
  const auto status = driver.calibrationStatus();
  NSMutableArray *sensors = [NSMutableArray arrayWithCapacity:status.sensors.size()];
  for (const auto &sensor : status.sensors) {
    const auto &ref = sensor.reference;
    [sensors addObject:@{
      @"serial": [NSString stringWithUTF8String:ref.serial] ?: @"",
      @"streaming": @(sensor.streaming), @"seeingHeadset": @(sensor.sees_headset),
      @"frames": @(sensor.frames),
      @"placement": (ref.flags & MVR_REFERENCE_POSE_VALID) ? pose(ref.pose) : NSNull.null,
    }];
  }
  mvr_tracking_response tracking{};
  driver.tracking(0, tracking);
  NSMutableArray *hands = [NSMutableArray arrayWithCapacity:2];
  for (const auto &hand : tracking.controllers) {
    [hands addObject:@{
      @"connected": @((hand.flags & MVR_CONTROLLER_CONNECTED) != 0),
      @"ready": @((hand.flags & MVR_CONTROLLER_POSE_VALID) != 0),
      @"buttons": @(hand.buttons), @"trigger": @(hand.trigger), @"grip": @(hand.squeeze),
      @"stick": @[@(hand.thumbstick_x), @(hand.thumbstick_y)],
    }];
  }
  const auto system = driver.systemInfo();
  return @{@"sensors": sensors, @"hands": hands, @"head": status.position_tracked ? pose(tracking.head) : NSNull.null,
           @"roomAligned": @(status.room_aligned), @"grid": @(status.grid),
           @"sliderIpd": @(status.slider_ipd * 1000), @"renderIpd": @(system.ipd * 1000),
           @"playArea": @{@"width": @(system.play_area_width), @"depth": @(system.play_area_depth)}};
}

class WebFramePool {
public:
  WebFramePool() {
    const vImage_YpCbCrPixelRange range{0, 128, 255, 255, 255, 0, 255, 0};
    ycbcr_ready_ = vImageConvert_YpCbCrToARGB_GenerateConversion(
                       kvImage_YpCbCrToARGBMatrix_ITU_R_709_2, &range, &ycbcr_info_,
                       kvImage420Yp8_Cb8_Cr8, kvImageARGB8888, kvImageNoFlags) == kvImageNoError;
  }
  ~WebFramePool() { if (pool_) CVPixelBufferPoolRelease(pool_); }

  CVPixelBufferRef copy(const uint8_t *rgba, uint32_t width, uint32_t height) {
    CVPixelBufferRef buffer = acquire(width, height);
    if (!buffer)
      return nullptr;
    auto *dst = static_cast<uint8_t *>(CVPixelBufferGetBaseAddress(buffer));
    const size_t stride = CVPixelBufferGetBytesPerRow(buffer);
    for (uint32_t y = 0; y < height; ++y) {
      const auto *src = rgba + size_t(height - y - 1) * width * 4;
      auto *row = dst + y * stride;
      for (uint32_t x = 0; x < width; ++x) {
        row[x * 4] = src[x * 4 + 2];
        row[x * 4 + 1] = src[x * 4 + 1];
        row[x * 4 + 2] = src[x * 4];
        row[x * 4 + 3] = 255;
      }
    }
    CVPixelBufferUnlockBaseAddress(buffer, 0);
    return buffer;
  }

  CVPixelBufferRef copyI420(const uint8_t *i420, uint32_t width, uint32_t height) {
    if (!ycbcr_ready_)
      return nullptr;
    CVPixelBufferRef buffer = acquire(width, height);
    if (!buffer)
      return nullptr;
    const size_t y_size = size_t(width) * height;
    const size_t uv_size = y_size / 4;
    const vImage_Buffer src_y{const_cast<uint8_t *>(i420), height, width, width};
    const vImage_Buffer src_u{const_cast<uint8_t *>(i420 + y_size), height / 2, width / 2, width / 2};
    const vImage_Buffer src_v{const_cast<uint8_t *>(i420 + y_size + uv_size), height / 2, width / 2, width / 2};
    vImage_Buffer dst_buf{CVPixelBufferGetBaseAddress(buffer), height, width, CVPixelBufferGetBytesPerRow(buffer)};
    static constexpr uint8_t kPermuteBGRA[4] = {3, 2, 1, 0};
    const vImage_Error err = vImageConvert_420Yp8_Cb8_Cr8ToARGB8888(
        &src_y, &src_u, &src_v, &dst_buf, &ycbcr_info_, kPermuteBGRA, 255, kvImageNoFlags);
    CVPixelBufferUnlockBaseAddress(buffer, 0);
    if (err != kvImageNoError) {
      CVPixelBufferRelease(buffer);
      return nullptr;
    }
    return buffer;
  }

private:
  CVPixelBufferRef acquire(uint32_t width, uint32_t height) {
    if (!pool_ || width != width_ || height != height_) {
      if (pool_)
        CVPixelBufferPoolRelease(pool_);
      pool_ = nullptr;
      width_ = width;
      height_ = height;
      NSDictionary *attrs = @{
        (NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
        (NSString *)kCVPixelBufferWidthKey: @(width),
        (NSString *)kCVPixelBufferHeightKey: @(height),
        (NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
        (NSString *)kCVPixelBufferMetalCompatibilityKey: @YES
      };
      if (CVPixelBufferPoolCreate(nullptr, nullptr, (__bridge CFDictionaryRef)attrs, &pool_) != kCVReturnSuccess)
        return nullptr;
    }
    NSDictionary *aux = @{(NSString *)kCVPixelBufferPoolAllocationThresholdKey: @6};
    CVPixelBufferRef buffer = nullptr;
    if (CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(nullptr, pool_, (__bridge CFDictionaryRef)aux,
                                                          &buffer) != kCVReturnSuccess)
      return nullptr;
    if (CVPixelBufferLockBaseAddress(buffer, 0) != kCVReturnSuccess) {
      CVPixelBufferRelease(buffer);
      return nullptr;
    }
    return buffer;
  }

  CVPixelBufferPoolRef pool_ = nullptr;
  uint32_t width_ = 0;
  uint32_t height_ = 0;
  vImage_YpCbCrToARGB ycbcr_info_{};
  bool ycbcr_ready_ = false;
};

} // namespace

void runMacRiftWeb(int fd, Driver &driver) {
  int no_sigpipe = 1;
  if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &no_sigpipe, sizeof(no_sigpipe)) != 0)
    return;
  std::vector<uint8_t> bytes;
  std::array<mvr_tracking_response, 32> samples{};
  WebFramePool pool;
  uint64_t last_frame = 0;
  uint32_t size = 0;
  while (readAll(fd, &size, sizeof(size)) && size > 0 && size <= kFrameHeader + kMaxWidth * kMaxHeight * 4) {
    @autoreleasepool {
      bytes.resize(size);
      if (!readAll(fd, bytes.data(), bytes.size()))
        break;
      NSDictionary *response = @{@"ok": @NO};
      if (size == 1 && bytes[0] == 'P') {
        mvr_tracking_response state{};
        response = sample(driver, state);
        if (state.sample_id)
          samples[state.sample_id % samples.size()] = state;
      } else if (size == 1 && bytes[0] == 'E') {
        driver.endWebPresentation();
        response = @{@"ok": @YES};
      } else if (size == 1 && bytes[0] == 'R') {
        driver.recenter();
        response = @{@"ok": @YES};
      } else if (size == 1 && bytes[0] == 'D') {
        response = calibration(driver);
      } else if (size == 13 && bytes[0] == 'C') {
        const RoomSetup room{field<float>(&bytes[1]), field<float>(&bytes[5]), field<float>(&bytes[9])};
        response = @{@"ok": @(driver.captureRoom(room))};
      } else if (size == 2 && bytes[0] == 'G' && bytes[1] < 2) {
        response = @{@"ok": @(driver.setCalibrationGrid(bytes[1] != 0))};
      } else if (size == 2 && bytes[0] == 'J' && bytes[1] < 2) {
        response = @{@"ok": @(driver.setHomeHands(bytes[1] != 0))};
      } else if (size == 1 && bytes[0] == 'Q') {
        NSNumber *launch = @(static_cast<int>(driver.takeHomeLaunch()));
        if (const auto view = driver.desktopView())
          response = @{@"launch": launch, @"desktopView": @{
              @"zoom": @(view->zoom), @"size": @(view->size), @"border": @(view->border)}};
        else
          response = @{@"launch": launch};
      } else if (size == 10 && bytes[0] == 'H' && driver.connected()) {
        const auto intensity = field<float>(&bytes[2]);
        const auto duration = field<float>(&bytes[6]);
        if (bytes[1] < 2 && std::isfinite(intensity) && std::isfinite(duration)) {
          driver.haptic(bytes[1], std::clamp(duration, 0.f, 1.f), 0.f, std::clamp(intensity, 0.f, 1.f));
          response = @{@"ok": @YES};
        }
      } else if (size >= kFrameHeader && (bytes[0] == 'F' || bytes[0] == 'Y') && driver.connected()) {
        const bool i420 = bytes[0] == 'Y';
        const auto id = field<uint64_t>(&bytes[1]);
        const auto width = field<uint32_t>(&bytes[9]);
        const auto height = field<uint32_t>(&bytes[13]);
        const auto &state = samples[id % samples.size()];
        const auto latency = nowNs() - state.time_ns;
        const size_t expected = i420 ? size_t(width) * height * 3 / 2 : size_t(width) * height * 4;
        const bool dims_ok = width > 0 && width <= kMaxWidth && height > 0 && height <= kMaxHeight &&
                             (i420 ? (width % 8 == 0 && height % 4 == 0) : (width % 2 == 0));
        if (id > last_frame && id == state.sample_id && latency < 250'000'000 && dims_ok &&
            size == kFrameHeader + expected) {
          CVPixelBufferRef buffer = i420 ? pool.copyI420(bytes.data() + kFrameHeader, width, height)
                                         : pool.copy(bytes.data() + kFrameHeader, width, height);
          if (buffer) {
            FrameInfo frame;
            frame.sample_id = id;
            frame.display_time_ns = state.time_ns;
            frame.submitted_ns = frame.composed_ns = nowNs();
            frame.head_orientation = state.head.orientation;
            frame.has_orientation = true;
            frame.from_web = true;
            driver.displayFrame(frame, buffer);
            CVPixelBufferRelease(buffer);
            last_frame = id;
            response = @{@"ok": @YES};
          }
        }
      }
      if (!reply(fd, response))
        break;
    }
  }
  driver.endWebPresentation();
}

} // namespace metalvr
