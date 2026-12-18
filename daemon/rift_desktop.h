#pragma once

#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>

#include "metalvr_protocol.h"

#include <optional>

@class MVRDesktopStream;

namespace metalvr {

enum class DesktopState { Closed, Connecting, Live, ScreenPermission, NoDisplay, Interrupted };

struct DesktopPicture {
  DesktopState state = DesktopState::Closed;
  CVPixelBufferRef buffer = nullptr; // retained for the caller
  CGDirectDisplayID display = kCGNullDirectDisplay;
  CGRect display_bounds = {};
};

class RiftDesktopCapture {
public:
  RiftDesktopCapture();
  ~RiftDesktopCapture();
  void open(CGDirectDisplayID headset);
  void close(DesktopState state = DesktopState::Closed);
  DesktopPicture picture() const;

private:
  MVRDesktopStream *stream_;
};

struct DesktopPoint {
  double u, v; // normalized against the displayed image, excluding letterboxing
};

// Owns the system mouse state only while a Touch controller is targeting a visible desktop.
class RiftDesktopPointer {
public:
  RiftDesktopPointer();
  ~RiftDesktopPointer();
  void suspend();
  std::optional<int> update(CGRect screen, const std::optional<DesktopPoint> (&points)[2],
                            const mvr_controller_state (&hands)[2], int64_t now);

private:
  void post(CGEventType event, CGPoint point, CGMouseButton button, int clicks = 0);
  void release();
  CGEventSourceRef source_ = nullptr;
  bool trigger_armed_[2]{};
  bool right_armed_[2]{};
  int drag_ = -1;
  int pointing_ = -1;
  int clicks_ = 0;
  bool moved_ = false;
  CGPoint location_{};
  CGPoint down_location_{};
  int64_t last_down_ = 0;
  int64_t scroll_time_ = 0;
  double scroll_x_ = 0;
  double scroll_y_ = 0;
};

} // namespace metalvr
