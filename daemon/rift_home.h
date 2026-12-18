#pragma once

#import <CoreGraphics/CoreGraphics.h>
#import <Metal/Metal.h>

#include "metalvr_protocol.h"
#include "driver.h"
#include "rift_desktop.h"

#include <array>
#include <string>

namespace metalvr {

constexpr uint32_t kRiftHomeWidth = 1120, kRiftHomeHeight = 662;
constexpr float kRiftHomeWorldWidth = 2.48f, kRiftHomeDistance = 2.35f;
constexpr float kRiftDesktopWorldWidth = 2.82f;
constexpr float kTouchViewTan = 1.65f;

enum class RiftHomePage { Welcome, Lens, Tracking, Desktop };
enum class RiftHomeAction {
  None, Lens, Tracking, Back, ToggleGrid, TestLeft, TestRight, WebSample, VideoSample,
  OpenDesktop, RetryDesktop, DesktopOptions, DesktopZoomOut, DesktopZoomIn, DesktopSmaller, DesktopLarger,
  DesktopBorder, DesktopReset
};

struct RiftHomeStatus {
  uint32_t width = 0;
  uint32_t height = 0;
  int refresh_hz = 0;
  int ipd_tenths_mm = 0;
  int slider_tenths_mm = 0;
  bool position_tracked = false;
  unsigned connected_hands = 0;
  unsigned tracked_hands = 0;
  bool grid = false;
  RiftHomePage page = RiftHomePage::Welcome;
  RiftHomeAction hover = RiftHomeAction::None;
  bool continue_in_chrome = false;
  DesktopState desktop_state = DesktopState::Closed;
  bool desktop_control = false;
  DesktopViewSettings desktop_view;
  bool desktop_options = false;

  bool operator==(const RiftHomeStatus &) const = default;
};

float riftHomeSurfaceWidth(RiftHomePage page, int desktop_size = 100);
std::optional<DesktopPoint> riftHomeRay(const mvr_controller_state &hand, RiftHomePage page, int desktop_size = 100);
CGRect riftDesktopImageRect(double aspect, bool options_open = false);
CGRect riftDesktopCrop(int zoom, DesktopPoint center);
std::optional<DesktopPoint> riftDesktopPoint(CGRect image, CGRect crop, DesktopPoint point);

struct RiftHomeSelection {
  float u = 0, v = 0;
  bool pointing = false;
  RiftHomeAction hover = RiftHomeAction::None;
  RiftHomeAction pressed = RiftHomeAction::None;
};

class RiftHomeInput {
public:
  RiftHomeSelection update(const RiftHomeStatus &status, const mvr_controller_state (&hands)[2]);
  void suspend() { armed_.fill(false); }

private:
  std::array<bool, 2> armed_{};
};

// Caches the menu raster until a value or control state changes.
class RiftHomePanel {
public:
  RiftHomePanel(const std::string &assets, bool light);
  ~RiftHomePanel();

  id<MTLTexture> texture(id<MTLDevice> device, const RiftHomeStatus &status);

private:
  CGFontRef font_ = nullptr;
  CGImageRef icon_ = nullptr;
  CGImageRef feature_ = nullptr;
  std::array<CGImageRef, 5> control_icons_{};
  bool light_;
  RiftHomeStatus status_;
  int64_t next_update_ns_ = 0;
  int64_t next_hover_ns_ = 0;
  id<MTLTexture> texture_ = nil;
};

class RiftTouchModels {
public:
  RiftTouchModels(id<MTLDevice> device, id<MTLLibrary> library, const std::string &assets);
  bool ready() const { return color_ != nil; }
  id<MTLTexture> render(id<MTLCommandBuffer> command, mvr_quat head_rotation,
                        const mvr_vec3 (&eyes)[2], const mvr_controller_state (&hands)[2]) const;

private:
  struct Mesh {
    id<MTLBuffer> vertices = nil;
    id<MTLTexture> color = nil;
    NSUInteger count = 0;
  };
  Mesh meshes_[2];
  id<MTLRenderPipelineState> pipeline_ = nil;
  id<MTLDepthStencilState> depth_state_ = nil;
  id<MTLTexture> color_ = nil;
  id<MTLTexture> depth_ = nil;
};

} // namespace metalvr
