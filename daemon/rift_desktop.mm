#include "rift_desktop.h"

#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <mutex>

#include "common.h"

using metalvr::DesktopPicture;
using metalvr::DesktopState;
using metalvr::logInfo;

@interface MVRDesktopStream : NSObject <SCStreamOutput, SCStreamDelegate>
- (void)openOnMacDisplayExcluding:(CGDirectDisplayID)headset;
- (void)closeCaptureWithState:(DesktopState)state;
- (DesktopPicture)picture;
@end

namespace {

SCDisplay *chooseDisplay(NSArray<SCDisplay *> *displays, CGDirectDisplayID headset) {
  SCDisplay *fallback = nil;
  const auto main = CGMainDisplayID();
  const auto mirror_source = CGDisplayMirrorsDisplay(headset);
  for (SCDisplay *display in displays) {
    const auto id = display.displayID;
    if (id == headset || id == mirror_source || CGDisplayMirrorsDisplay(id) == headset ||
        !CGDisplayIsActive(id) || CGRectIsEmpty(CGDisplayBounds(id))) continue;
    if (id == main) return display;
    if (!fallback || CGDisplayIsBuiltin(id)) fallback = display;
  }
  return fallback;
}

} // namespace

@implementation MVRDesktopStream {
  dispatch_queue_t queue_;
  SCStream *stream_; // queue_ only
  std::atomic<uint64_t> generation_;
  uint64_t active_generation_; // queue_ only
  std::mutex mutex_;
  DesktopPicture picture_;
}

- (instancetype)init {
  if ((self = [super init])) queue_ = dispatch_queue_create("macriftvr.desktop-capture", DISPATCH_QUEUE_SERIAL);
  return self;
}

- (void)dealloc {
  if (picture_.buffer) CVPixelBufferRelease(picture_.buffer);
}

- (DesktopPicture)picture {
  std::lock_guard lock(mutex_);
  DesktopPicture snapshot = picture_;
  if (snapshot.buffer) CVPixelBufferRetain(snapshot.buffer);
  return snapshot;
}

- (void)stopOnQueue {
  if (!stream_) return;
  [stream_ removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
  [stream_ stopCaptureWithCompletionHandler:nil];
  stream_ = nil;
}

- (void)setState:(DesktopState)state generation:(uint64_t)generation {
  std::lock_guard lock(mutex_);
  if (generation_ != generation) return;
  if (picture_.buffer) CVPixelBufferRelease(picture_.buffer);
  picture_ = {state};
}

- (void)closeCaptureWithState:(DesktopState)state {
  const uint64_t generation = ++generation_;
  [self setState:state generation:generation];
  dispatch_async(queue_, ^{ [self stopOnQueue]; });
}

- (void)openOnMacDisplayExcluding:(CGDirectDisplayID)headset {
  const uint64_t generation = ++generation_;
  [self setState:DesktopState::Connecting generation:generation];
  dispatch_async(queue_, ^{
    [self stopOnQueue];
    if (generation != generation_) return;
    if (!CGPreflightScreenCaptureAccess()) {
      logInfo("rift: macOS denied Screen Recording for the running MacRiftVR build");
      [self setState:DesktopState::ScreenPermission generation:generation];
      return;
    }
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *content, NSError *error) {
      dispatch_async(queue_, ^{
        if (generation != generation_) return;
        if (error || !content) {
          logInfo("rift: ScreenCaptureKit could not list displays: %s", error.localizedDescription.UTF8String ?: "no content");
          [self setState:CGPreflightScreenCaptureAccess() ? DesktopState::Interrupted : DesktopState::ScreenPermission
              generation:generation];
          return;
        }
        SCDisplay *display = chooseDisplay(content.displays, headset);
        if (!display) {
          [self setState:DesktopState::NoDisplay generation:generation];
          return;
        }
        [self startDisplay:display applications:content.applications generation:generation];
      });
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC), queue_, ^{
      {
        std::lock_guard lock(mutex_);
        if (generation_ != generation || picture_.state != DesktopState::Connecting) return;
        picture_.state = DesktopState::Interrupted;
        // A late response from ScreenCaptureKit must not bring a failed request back to life.
        ++generation_;
      }
      [self stopOnQueue];
    });
  });
}

- (void)startDisplay:(SCDisplay *)display applications:(NSArray<SCRunningApplication *> *)applications
         generation:(uint64_t)generation {
  const CGRect bounds = CGDisplayBounds(display.displayID);
  if (CGRectIsEmpty(bounds)) {
    [self setState:DesktopState::NoDisplay generation:generation];
    return;
  }
  NSMutableArray<SCRunningApplication *> *excluded = [NSMutableArray array];
  for (SCRunningApplication *application in applications)
    if (application.processID == NSProcessInfo.processInfo.processIdentifier) [excluded addObject:application];
  SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingApplications:excluded exceptingWindows:@[]];
  SCStreamConfiguration *configuration = [SCStreamConfiguration new];
  const double scale = std::min(double(display.width) / bounds.size.width, 1920.0 / std::max(bounds.size.width, bounds.size.height));
  configuration.width = std::max(2L, std::lround(bounds.size.width * scale));
  configuration.height = std::max(2L, std::lround(bounds.size.height * scale));
  configuration.pixelFormat = kCVPixelFormatType_32BGRA;
  configuration.colorSpaceName = kCGColorSpaceSRGB;
  configuration.minimumFrameInterval = CMTimeMake(1, 45);
  configuration.queueDepth = 3;
  configuration.showsCursor = YES;
  configuration.capturesAudio = NO;
  SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:configuration delegate:self];
  NSError *error = nil;
  if (![stream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:queue_ error:&error]) {
    logInfo("rift: desktop capture could not start: %s", error.localizedDescription.UTF8String ?: "no stream");
    [self setState:DesktopState::Interrupted generation:generation];
    return;
  }
  stream_ = stream;
  active_generation_ = generation;
  {
    std::lock_guard lock(mutex_);
    if (generation_ == generation) {
      picture_.display = display.displayID;
      picture_.display_bounds = bounds;
    }
  }
  [stream startCaptureWithCompletionHandler:^(NSError *start_error) {
    if (!start_error) return;
    dispatch_async(queue_, ^{
      if (stream != stream_ || generation != generation_) return;
      logInfo("rift: desktop capture failed: %s", start_error.localizedDescription.UTF8String);
      [self setState:CGPreflightScreenCaptureAccess() ? DesktopState::Interrupted : DesktopState::ScreenPermission
          generation:generation];
      [self stopOnQueue];
    });
  }];
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
  if (type != SCStreamOutputTypeScreen || stream != stream_) return;
  const CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
  if (attachments && CFArrayGetCount(attachments)) {
    NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
    NSNumber *status = info[SCStreamFrameInfoStatus];
    if (status && status.integerValue != SCFrameStatusComplete) return;
  }
  CVPixelBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
  if (!buffer) return;
  std::lock_guard lock(mutex_);
  if (generation_ != active_generation_) return;
  if (picture_.buffer) CVPixelBufferRelease(picture_.buffer);
  picture_.buffer = CVPixelBufferRetain(buffer);
  picture_.state = DesktopState::Live;
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  dispatch_async(queue_, ^{
    if (stream != stream_ || generation_ != active_generation_) return;
    logInfo("rift: desktop capture stopped: %s", error.localizedDescription.UTF8String ?: "unavailable");
    [self setState:CGPreflightScreenCaptureAccess() ? DesktopState::Interrupted : DesktopState::ScreenPermission
        generation:active_generation_];
    [self stopOnQueue];
  });
}
@end

namespace metalvr {

RiftDesktopCapture::RiftDesktopCapture() : stream_([MVRDesktopStream new]) {}
RiftDesktopCapture::~RiftDesktopCapture() { close(); }
void RiftDesktopCapture::open(CGDirectDisplayID headset) { [stream_ openOnMacDisplayExcluding:headset]; }
void RiftDesktopCapture::close(DesktopState state) { [stream_ closeCaptureWithState:state]; }
DesktopPicture RiftDesktopCapture::picture() const { return [stream_ picture]; }

RiftDesktopPointer::RiftDesktopPointer() : source_(CGEventSourceCreate(kCGEventSourceStatePrivate)) {
  if (source_) CGEventSourceSetLocalEventsSuppressionInterval(source_, 0);
}

RiftDesktopPointer::~RiftDesktopPointer() {
  suspend();
  if (source_) CFRelease(source_);
}

void RiftDesktopPointer::post(CGEventType event, CGPoint point, CGMouseButton button, int clicks) {
  if (CGEventRef mouse = CGEventCreateMouseEvent(source_, event, point, button)) {
    CGEventSetIntegerValueField(mouse, kCGMouseEventClickState, clicks);
    CGEventPost(kCGSessionEventTap, mouse);
    CFRelease(mouse);
  }
}

void RiftDesktopPointer::release() {
  if (drag_ < 0) return;
  post(kCGEventLeftMouseUp, location_, kCGMouseButtonLeft, clicks_);
  if (moved_) last_down_ = 0;
  drag_ = -1;
}

void RiftDesktopPointer::suspend() {
  release();
  pointing_ = -1;
  clicks_ = 0;
  last_down_ = 0;
  scroll_time_ = 0;
  scroll_x_ = scroll_y_ = 0;
  for (int i = 0; i < 2; ++i) trigger_armed_[i] = right_armed_[i] = false;
}

std::optional<int> RiftDesktopPointer::update(CGRect screen, const std::optional<DesktopPoint> (&points)[2],
                                             const mvr_controller_state (&hands)[2], int64_t now) {
  bool press[2]{}, context[2]{};
  for (int i = 0; i < 2; ++i) {
    if (!(hands[i].flags & MVR_CONTROLLER_POSE_VALID)) {
      trigger_armed_[i] = right_armed_[i] = false;
      continue;
    }
    press[i] = hands[i].trigger >= 0.70f && trigger_armed_[i];
    if (press[i]) trigger_armed_[i] = false;
    else if (hands[i].trigger <= 0.30f) trigger_armed_[i] = true;
    const bool primary = (hands[i].buttons & MVR_BUTTON_PRIMARY) != 0;
    context[i] = primary && right_armed_[i];
    right_armed_[i] = !primary;
  }

  int hand = drag_;
  if (hand < 0) {
    hand = pointing_ >= 0 && points[pointing_] ? pointing_ : points[1] ? 1 : points[0] ? 0 : -1;
    for (int i = 0; i < 2; ++i)
      if (points[i] && (press[i] || context[i])) { hand = i; break; }
  }
  if (hand < 0 || !points[hand]) {
    release();
    pointing_ = -1;
    scroll_time_ = 0;
    scroll_x_ = scroll_y_ = 0;
    return std::nullopt;
  }

  const DesktopPoint point = *points[hand];
  const CGPoint position = CGPointMake(screen.origin.x + std::clamp(point.u * screen.size.width, 0.0, screen.size.width - 1),
                                       screen.origin.y + std::clamp(point.v * screen.size.height, 0.0, screen.size.height - 1));
  if (std::hypot(location_.x - position.x, location_.y - position.y) >= 1 || hand != pointing_) {
    location_ = position;
    if (drag_ >= 0) {
      moved_ |= std::hypot(location_.x - down_location_.x, location_.y - down_location_.y) > 4;
      post(kCGEventLeftMouseDragged, location_, kCGMouseButtonLeft, clicks_);
    } else {
      post(kCGEventMouseMoved, location_, kCGMouseButtonLeft);
    }
  }

  if (drag_ >= 0 && hands[hand].trigger <= 0.30f) release();
  if (drag_ < 0 && press[hand]) {
    location_ = position;
    const bool near = std::hypot(location_.x - down_location_.x, location_.y - down_location_.y) <= 6;
    const auto interval = static_cast<int64_t>(NSEvent.doubleClickInterval * 1e9);
    clicks_ = last_down_ && now - last_down_ <= interval && near ? clicks_ + 1 : 1;
    down_location_ = location_;
    last_down_ = now;
    moved_ = false;
    drag_ = hand;
    post(kCGEventLeftMouseDown, location_, kCGMouseButtonLeft, clicks_);
  } else if (drag_ < 0 && context[hand]) {
    last_down_ = 0;
    post(kCGEventRightMouseDown, position, kCGMouseButtonRight, 1);
    post(kCGEventRightMouseUp, position, kCGMouseButtonRight, 1);
  }

  if (drag_ < 0 && pointing_ == hand && scroll_time_) {
    const auto axis = [](double value) { return std::copysign(std::max(0.0, std::abs(value) - 0.25), value); };
    const double seconds = std::clamp((now - scroll_time_) / 1e9, 0.0, 0.04);
    scroll_x_ -= axis(hands[hand].thumbstick_x) * seconds * 1100;
    scroll_y_ += axis(hands[hand].thumbstick_y) * seconds * 1100;
    const int horizontal = static_cast<int>(scroll_x_), vertical = static_cast<int>(scroll_y_);
    if (horizontal || vertical) {
      if (CGEventRef wheel = CGEventCreateScrollWheelEvent(source_, kCGScrollEventUnitPixel, 2, vertical, horizontal)) {
        CGEventSetLocation(wheel, position);
        CGEventPost(kCGSessionEventTap, wheel);
        CFRelease(wheel);
      }
      scroll_x_ -= horizontal;
      scroll_y_ -= vertical;
    }
  } else {
    scroll_x_ = scroll_y_ = 0;
  }
  pointing_ = hand;
  scroll_time_ = now;
  return hand;
}

} // namespace metalvr
