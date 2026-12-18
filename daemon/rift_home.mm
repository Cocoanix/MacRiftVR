#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

#include "common.h"
#include "metalvr_math.h"
#include "rift_home.h"

#include <algorithm>
#include <array>
#include <span>
#include <vector>

namespace metalvr {
namespace {

using Action = RiftHomeAction;
using Page = RiftHomePage;

struct Button {
  Action action;
  int x, y, width, height;
  const char *label;
};
constexpr CGRect kDashboardBounds = {{22, 18}, {1076, 516}};
constexpr CGRect kDockBounds = {{174, 552}, {772, 94}};
constexpr CGRect kFeatureBounds = {{320, 190}, {738, 188}};
constexpr std::array kDockButtons{
    Button{Action::Back, 188, 566, 176, 66, "Home"},
    Button{Action::OpenDesktop, 376, 566, 176, 66, "Desktop"},
    Button{Action::Lens, 564, 566, 176, 66, "Lens"},
    Button{Action::Tracking, 752, 566, 180, 66, "Tracking"},
};
constexpr std::array kWelcomeButtons{
    Button{Action::VideoSample, 344, 300, 228, 60, "Play sample"},
    Button{Action::WebSample, 854, 406, 204, 60, "Open demo"},
};
constexpr std::array kLensButtons{
    Button{Action::ToggleGrid, 320, 388, 286, 66, "Show lens grid"},
};
constexpr std::array kTrackingButtons{
    Button{Action::TestLeft, 834, 268, 224, 60, "Test vibration"},
    Button{Action::TestRight, 834, 370, 224, 60, "Test vibration"},
};
constexpr std::array kDesktopButtons{
    Button{Action::Back, 866, 24, 222, 66, "Back to home"},
    Button{Action::DesktopOptions, 641, 24, 205, 66, "View options"},
    Button{Action::RetryDesktop, 418, 390, 284, 70, "Try again"},
};
constexpr std::array kDesktopOptions{
    Button{Action::DesktopZoomOut, 54, 561, 58, 60, "−"},
    Button{Action::DesktopZoomIn, 207, 561, 58, 60, "+"},
    Button{Action::DesktopSmaller, 308, 561, 58, 60, "−"},
    Button{Action::DesktopLarger, 461, 561, 58, 60, "+"},
    Button{Action::DesktopBorder, 579, 561, 228, 60, "Hide border"},
    Button{Action::DesktopReset, 838, 561, 220, 60, "Reset view"},
};

std::span<const Button> buttons(Page page) {
  switch (page) {
    case Page::Lens: return kLensButtons;
    case Page::Tracking: return kTrackingButtons;
    case Page::Desktop: return kDesktopButtons;
    default: return kWelcomeButtons;
  }
}

bool enabled(Action action, const RiftHomeStatus &status) {
  if (action == Action::TestLeft) return (status.connected_hands & 1u) != 0;
  if (action == Action::TestRight) return (status.connected_hands & 2u) != 0;
  if (action == Action::DesktopZoomOut) return status.desktop_view.zoom > DesktopViewSettings::min_zoom;
  if (action == Action::DesktopZoomIn) return status.desktop_view.zoom < DesktopViewSettings::max_zoom;
  if (action == Action::DesktopSmaller) return status.desktop_view.size > DesktopViewSettings::min_size;
  if (action == Action::DesktopLarger) return status.desktop_view.size < DesktopViewSettings::max_size;
  return true;
}

bool visible(Action action, const RiftHomeStatus &status) {
  if (action == Action::DesktopOptions) return status.desktop_state == DesktopState::Live;
  return action != Action::RetryDesktop || (status.desktop_state != DesktopState::Live &&
      status.desktop_state != DesktopState::Connecting);
}

Action hitButton(std::span<const Button> group, CGPoint point, const RiftHomeStatus &status) {
  for (const Button &button : group) {
    if (CGRectContainsPoint(CGRectMake(button.x, button.y, button.width, button.height), point) &&
        visible(button.action, status) && enabled(button.action, status))
      return button.action;
  }
  return Action::None;
}

void color(CGContextRef context, uint32_t rgb) {
  CGContextSetRGBFillColor(context, ((rgb >> 16) & 255) / 255.0, ((rgb >> 8) & 255) / 255.0, (rgb & 255) / 255.0, 1);
}

CGRect fromTop(CGFloat x, CGFloat y, CGFloat width, CGFloat height) {
  return CGRectMake(x, kRiftHomeHeight - y - height, width, height);
}

CGRect fromTop(CGRect rect) {
  return fromTop(rect.origin.x, rect.origin.y, rect.size.width, rect.size.height);
}

void roundRect(CGContextRef context, CGRect rect, CGFloat radius, uint32_t fill) {
  CGPathRef path = CGPathCreateWithRoundedRect(rect, radius, radius, nullptr);
  color(context, fill);
  CGContextAddPath(context, path);
  CGContextFillPath(context);
  CGPathRelease(path);
}

void frame(CGContextRef context, CGRect rect, CGFloat radius, uint32_t fill, uint32_t border) {
  rect = fromTop(rect);
  roundRect(context, rect, radius, border);
  roundRect(context, CGRectInset(rect, 1.5, 1.5), radius - 1.5, fill);
}

void drawCover(CGContextRef context, CGImageRef image, CGRect card, double start_x, double radius) {
  if (!image) return;
  const CGRect target = fromTop(start_x, CGRectGetMinY(card), CGRectGetMaxX(card) - start_x, card.size.height);
  const double scale = std::max(target.size.width / CGImageGetWidth(image), target.size.height / CGImageGetHeight(image));
  const double width = CGImageGetWidth(image) * scale, height = CGImageGetHeight(image) * scale;
  CGContextSaveGState(context);
  CGPathRef outline = CGPathCreateWithRoundedRect(fromTop(card), radius, radius, nullptr);
  CGContextAddPath(context, outline);
  CGPathRelease(outline);
  CGContextClip(context);
  CGContextClipToRect(context, target);
  CGContextDrawImage(context, CGRectMake(CGRectGetMidX(target) - width * 0.5, CGRectGetMidY(target) - height * 0.5,
                                         width, height), image);
  CGContextRestoreGState(context);
}

void drawGlyph(CGContextRef context, CGImageRef image, CGRect target, uint32_t ink) {
  if (!image) return;
  CGContextSaveGState(context);
  CGContextClipToMask(context, target, image);
  color(context, ink);
  CGContextFillRect(context, target);
  CGContextRestoreGState(context);
}

enum class Align { Left, Center, Right };
void text(CGContextRef context, CGFontRef bold, NSString *value, CGFloat size, CGFloat x, CGFloat baseline,
          uint32_t fill, Align align = Align::Left) {
  CTFontRef font = bold ? CTFontCreateWithGraphicsFont(bold, size, nullptr, nullptr)
                        : CTFontCreateWithName(CFSTR("HelveticaNeue-Bold"), size, nullptr);
  NSDictionary *attributes = @{
    (__bridge NSString *)kCTFontAttributeName: (__bridge id)font,
    (__bridge NSString *)kCTForegroundColorFromContextAttributeName: @YES
  };
  NSAttributedString *label = [[NSAttributedString alloc] initWithString:value attributes:attributes];
  CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)label);
  color(context, fill);
  if (align != Align::Left) {
    const double width = CTLineGetTypographicBounds(line, nullptr, nullptr, nullptr);
    x -= align == Align::Center ? width * 0.5 : width;
  }
  CGContextSetTextPosition(context, x, kRiftHomeHeight - baseline);
  CTLineDraw(line, context);
  CFRelease(line);
  CFRelease(font);
}

NSString *spacing(int tenths) {
  return tenths > 0 ? [NSString stringWithFormat:@"%.1f mm", tenths / 10.0] : @"Reading slider";
}

NSString *touchState(const RiftHomeStatus &status, unsigned hand) {
  const unsigned mask = 1u << hand;
  if (status.tracked_hands & mask) return @"Ready to point";
  if (status.connected_hands & mask) return @"Connected · waiting for pose";
  return @"Sleeping or disconnected";
}

CGImageRef loadImage(NSString *path) {
  NSURL *url = [NSURL fileURLWithPath:path];
  if (CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, nullptr)) {
    CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, nullptr);
    CFRelease(source);
    return image;
  }
  return nullptr;
}

id<MTLTexture> upload(id<MTLDevice> device, const uint8_t *pixels, NSUInteger width, NSUInteger height) {
  MTLTextureDescriptor *descriptor = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm_sRGB
      width:width height:height mipmapped:NO];
  descriptor.storageMode = MTLStorageModeShared;
  descriptor.usage = MTLTextureUsageShaderRead;
  id<MTLTexture> texture = [device newTextureWithDescriptor:descriptor];
  [texture replaceRegion:MTLRegionMake2D(0, 0, width, height) mipmapLevel:0 withBytes:pixels bytesPerRow:width * 4];
  return texture;
}

CGContextRef raster(uint8_t *pixels, NSUInteger width, NSUInteger height) {
  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef context = CGBitmapContextCreate(pixels, width, height, 8, width * 4, space,
      static_cast<uint32_t>(kCGBitmapByteOrder32Little) | static_cast<uint32_t>(kCGImageAlphaPremultipliedFirst));
  CGColorSpaceRelease(space);
  return context;
}

} // namespace

float riftHomeSurfaceWidth(RiftHomePage page, int desktop_size) {
  return page == Page::Desktop ? kRiftDesktopWorldWidth * (desktop_size / 100.0f) : kRiftHomeWorldWidth;
}

std::optional<DesktopPoint> riftHomeRay(const mvr_controller_state &hand, RiftHomePage page, int desktop_size) {
  if (!(hand.flags & MVR_CONTROLLER_POSE_VALID)) return std::nullopt;
  const auto direction = quatRotate(hand.aim.orientation, {0, 0, -1});
  if (direction.z >= -1e-4f) return std::nullopt;
  const float distance = (-kRiftHomeDistance - hand.aim.position.z) / direction.z;
  if (distance <= 0) return std::nullopt;
  const auto hit = hand.aim.position + direction * distance;
  const float width = riftHomeSurfaceWidth(page, desktop_size);
  const double u = 0.5 + hit.x / width;
  const double v = 0.5 - hit.y / (width * kRiftHomeHeight / kRiftHomeWidth);
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return std::nullopt;
  const CGPoint pixel = CGPointMake(u * kRiftHomeWidth, v * kRiftHomeHeight);
  if (page != Page::Desktop && !CGRectContainsPoint(kDashboardBounds, pixel) &&
      !CGRectContainsPoint(kDockBounds, pixel)) return std::nullopt;
  return DesktopPoint{u, v};
}

CGRect riftDesktopImageRect(double aspect, bool options_open) {
  constexpr double max_width = kRiftHomeWidth - 64;
  const double max_height = options_open ? 404 : 500;
  const double width = std::min(max_width, max_height * aspect);
  const double height = width / aspect;
  return CGRectMake((kRiftHomeWidth - width) / (2 * kRiftHomeWidth), (104 + (max_height - height) / 2) / kRiftHomeHeight,
                    width / kRiftHomeWidth, height / kRiftHomeHeight);
}

CGRect riftDesktopCrop(int zoom, DesktopPoint center) {
  const double span = 100.0 / zoom;
  return CGRectMake(std::clamp(center.u - span / 2, 0.0, 1.0 - span),
                    std::clamp(center.v - span / 2, 0.0, 1.0 - span), span, span);
}

std::optional<DesktopPoint> riftDesktopPoint(CGRect image, CGRect crop, DesktopPoint point) {
  if (!CGRectContainsPoint(image, CGPointMake(point.u, point.v))) return std::nullopt;
  return DesktopPoint{crop.origin.x + (point.u - image.origin.x) * crop.size.width / image.size.width,
                      crop.origin.y + (point.v - image.origin.y) * crop.size.height / image.size.height};
}

RiftHomeSelection RiftHomeInput::update(const RiftHomeStatus &status, const mvr_controller_state (&hands)[2]) {
  RiftHomeSelection selection;
  for (int i = 0; i < 2; ++i) {
    const auto &hand = hands[i];
    if (!(hand.flags & MVR_CONTROLLER_POSE_VALID)) {
      armed_[i] = false;
      continue;
    }
    const bool clicked = hand.trigger >= 0.70f && armed_[i];
    if (hand.trigger <= 0.30f) armed_[i] = true;
    if (clicked) armed_[i] = false;
    const auto point = riftHomeRay(hand, status.page, status.desktop_view.size);
    if (!point) continue;
    const float u = point->u, v = point->v;
    if (selection.pointing && !clicked && selection.hover != Action::None) continue;
    const CGPoint pixel = CGPointMake(u * kRiftHomeWidth, v * kRiftHomeHeight);
    Action hover = hitButton(buttons(status.page), pixel, status);
    if (hover == Action::None && status.page == Page::Desktop && status.desktop_state == DesktopState::Live &&
        status.desktop_options)
      hover = hitButton(kDesktopOptions, pixel, status);
    if (hover == Action::None && status.page != Page::Desktop)
      hover = hitButton(kDockButtons, pixel, status);
    selection = {u, v, true, hover, clicked ? hover : Action::None};
    if (selection.pressed != Action::None) break;
  }
  return selection;
}

RiftHomePanel::RiftHomePanel(const std::string &assets, bool light) : light_(light) {
  NSString *directory = @(assets.c_str());
  icon_ = loadImage([directory stringByAppendingPathComponent:@"rift-home-icon.png"]);
  feature_ = loadImage([directory stringByAppendingPathComponent:@"rift-home-feature.jpg"]);
  const char *names[] = {"home", "monitor", "tune", "sensors", "language"};
  for (size_t i = 0; i < control_icons_.size(); ++i)
    control_icons_[i] = loadImage([directory stringByAppendingPathComponent:
        [NSString stringWithFormat:@"rift-home-%s.png", names[i]]]);
  NSString *font_path = [directory stringByAppendingPathComponent:@"rift-home-font.ttf"];
  if (CGDataProviderRef data = CGDataProviderCreateWithFilename(font_path.fileSystemRepresentation)) {
    font_ = CGFontCreateWithDataProvider(data);
    CGDataProviderRelease(data);
  }
}

RiftHomePanel::~RiftHomePanel() {
  if (icon_) CGImageRelease(icon_);
  if (feature_) CGImageRelease(feature_);
  for (CGImageRef glyph : control_icons_) {
    if (glyph) CGImageRelease(glyph);
  }
  if (font_) CGFontRelease(font_);
}

id<MTLTexture> RiftHomePanel::texture(id<MTLDevice> device, const RiftHomeStatus &status) {
  const int64_t now = nowNs();
  const bool interaction = status.page != status_.page || status.grid != status_.grid ||
      status.desktop_view != status_.desktop_view || status.desktop_options != status_.desktop_options ||
      status.desktop_state != status_.desktop_state || status.desktop_control != status_.desktop_control ||
      (status.hover != status_.hover && now >= next_hover_ns_);
  if (texture_ && (status == status_ || (!interaction && now < next_update_ns_))) return texture_;

  std::vector<uint8_t> pixels(size_t(kRiftHomeWidth) * kRiftHomeHeight * 4);
  CGContextRef context = raster(pixels.data(), kRiftHomeWidth, kRiftHomeHeight);
  if (!context) return texture_;

  const uint32_t foreground = light_ ? 0x000000 : 0xffffff;
  const uint32_t background = light_ ? 0xffffff : 0x000000;
  const uint32_t divider = light_ ? 0xd5d5d5 : 0x444444;
  const uint32_t surface = light_ ? 0xeeeeee : 0x242424;
  const uint32_t accent = 0xcbb6ff;
  const uint32_t accent_ink = light_ ? 0x553392 : accent;
  const bool desktop = status.page == Page::Desktop;
  const auto label = [&](NSString *value, double size, double x, double y, Align align = Align::Left) {
    text(context, font_, value, size, x, y, foreground, align);
  };
  const auto rule = [&](double x, double y, double width, double height = 1.5) {
    color(context, divider);
    CGContextFillRect(context, fromTop(x, y, width, height));
  };

  if (desktop) {
    const bool live = status.desktop_state == DesktopState::Live;
    const bool framed = !live || status.desktop_view.border;
    const bool options = live && status.desktop_options;
    if (framed) {
      frame(context, CGRectMake(0, 0, kRiftHomeWidth, kRiftHomeHeight), 24, background, divider);
      label(@"Desktop", 48, 40, 76);
      roundRect(context, fromTop(32, 104, kRiftHomeWidth - 64, options ? 404 : 500), 12, 0x141414);
    }
    NSString *message = nil, *detail = nil;
    switch (status.desktop_state) {
      case DesktopState::Closed:
      case DesktopState::Connecting:
        message = @"Opening your desktop…";
        break;
      case DesktopState::ScreenPermission:
        message = @"macOS blocked this build from capturing";
        detail = @"Re-allow MacRiftVR in Settings → Desktop access.";
        break;
      case DesktopState::NoDisplay:
        message = @"No separate Mac display found";
        detail = @"Use the Rift as an extended display.";
        break;
      case DesktopState::Interrupted:
        message = @"The desktop stream stopped";
        detail = @"Check your Mac’s display and try again.";
        break;
      case DesktopState::Live: break;
    }
    if (message) text(context, font_, message, 41, kRiftHomeWidth / 2.0, 290, 0xffffff, Align::Center);
    if (detail) text(context, font_, detail, 31, kRiftHomeWidth / 2.0, 346, 0xffffff, Align::Center);
    const bool zoomed = status.desktop_view.zoom > DesktopViewSettings::min_zoom;
    if (options) {
      frame(context, CGRectMake(32, 518, 1056, 134), 18, background, divider);
      label(@"Content zoom", 26, 159, 549, Align::Center);
      label(@"Screen size", 26, 414, 549, Align::Center);
      label([NSString stringWithFormat:@"%d%%", int(status.desktop_view.zoom)], 30, 159, 601, Align::Center);
      label([NSString stringWithFormat:@"%d%%", int(status.desktop_view.size)], 30, 414, 601, Align::Center);
      if (zoomed) label(@"Aim at the screen, then use grip + stick to pan.", 20, 54, 643);
      if (!status.desktop_control) label(@"View only", 20, 1058, 643, Align::Right);
    } else if (live && framed) {
      NSString *hint = !status.desktop_control ? @"View only  ·  Allow Accessibility in MacRiftVR Settings."
          : zoomed ? @"Trigger click or drag  ·  Stick scroll  ·  Grip + stick to pan"
                   : @"Trigger click or drag  ·  Stick scroll  ·  A/X right-click";
      label(hint, 29, 48, 642);
    }
  } else {
    frame(context, kDashboardBounds, 20, background, divider);
    frame(context, kDockBounds, 20, background, divider);
    if (icon_) CGContextDrawImage(context, fromTop(55, 39, 51, 51), icon_);
    label(@"MacRiftVR", 39, icon_ ? 115 : 56, 80);
    color(context, accent_ink);
    CGContextFillEllipseInRect(context, fromTop(1050, 61, 13, 13));
    label(@"Headset ready", 26, 1036, 77, Align::Right);
    rule(56, 108, 1008);
    rule(292, 132, 1.5, 374);

    label(@"Rift CV1", 34, 56, 164);
    label(@"Display", 23, 56, 218);
    if (status.width && status.height)
      label([NSString stringWithFormat:@"%u × %u", status.width, status.height], 30, 56, 256);
    else label(@"Online", 30, 56, 256);
    if (status.refresh_hz > 0) label([NSString stringWithFormat:@"%d Hz", status.refresh_hz], 24, 56, 287);
    label(@"Head tracking", 23, 56, 345);
    label(status.position_tracked ? @"Position + rotation" : @"Rotation only", 26, 56, 382);
    label(@"Touch controllers", 23, 56, 443);
    const unsigned controllers = unsigned(bool(status.tracked_hands & 1u)) + unsigned(bool(status.tracked_hands & 2u));
    label([NSString stringWithFormat:@"%u of 2 ready", controllers], 29, 56, 480);

    if (status.page == Page::Welcome) {
      label(@"Quick start", 39, 320, 164);
      roundRect(context, fromTop(kFeatureBounds), 13, light_ ? 0xf1f1f1 : 0x171717);
      drawCover(context, feature_, kFeatureBounds, 652, 13);
      label(@"Watch a 3D video", 37, 344, 249);
      label(@"Stereo sample in Chrome", 25, 344, 282);
      drawGlyph(context, control_icons_[4], fromTop(320, 413, 41, 41), accent_ink);
      label(@"WebXR demo", 31, 375, 431);
      label(@"Try head tracking in Chrome", 25, 375, 460);
      NSString *hint = status.continue_in_chrome ? @"Continue in Chrome on your Mac to start."
          : status.tracked_hands ? @"Point and squeeze the index trigger."
          : status.connected_hands ? @"Hold a Touch controller where your sensors can see it."
          : @"Wake a Touch controller to use this menu.";
      label(hint, 23, 320, 508);
    } else if (status.page == Page::Lens) {
      label(@"Lens spacing", 39, 320, 164);
      label(@"Move the physical slider until the image is sharp.", 29, 320, 216);
      rule(320, 240, 738);
      label(@"Headset slider", 30, 320, 287);
      label(spacing(status.slider_tenths_mm), 35, 1058, 287, Align::Right);
      label(@"Render spacing", 30, 320, 348);
      label(spacing(status.ipd_tenths_mm), 35, 1058, 348, Align::Right);
      const bool overridden = status.slider_tenths_mm > 0 && status.ipd_tenths_mm != status.slider_tenths_mm;
      label(overridden ? @"Lens override is active in Mac settings."
                       : @"Check the grid around the panel.", 25, 320, 507);
    } else {
      label(@"Tracking check", 39, 320, 164);
      label(@"Move the Rift and wake both Touch controllers.", 29, 320, 216);
      rule(320, 240, 738);
      for (unsigned hand = 0; hand < 2; ++hand) {
        const double offset = hand * 102;
        label(hand == 0 ? @"Left Touch" : @"Right Touch", 33, 320, 293 + offset);
        label(touchState(status, hand), 26, 320, 328 + offset);
      }
      rule(320, 352, 738);
      label(@"Room and sensor calibration are on the Mac.", 25, 320, 507);
    }
  }

  const auto drawButton = [&](const Button &button, CGImageRef glyph = nullptr, bool selected = false) {
    if (!visible(button.action, status)) return;
    const bool active = enabled(button.action, status);
    const bool focused = active && status.hover == button.action;
    const bool primary = button.action == Action::ToggleGrid || button.action == Action::VideoSample ||
                         button.action == Action::RetryDesktop;
    const uint32_t fill = focused ? (light_ ? 0xe9dfff : accent) : primary ? accent : surface;
    const CGRect bounds = fromTop(button.x, button.y, button.width, button.height);
    if (selected && !focused) {
      roundRect(context, bounds, button.height / 2.0, accent_ink);
      roundRect(context, CGRectInset(bounds, 2, 2), button.height / 2.0 - 2, background);
    } else {
      roundRect(context, bounds, button.height / 2.0, fill);
    }
    NSString *caption = button.action == Action::ToggleGrid && status.grid ? @"Hide lens grid" : @(button.label);
    if (button.action == Action::DesktopOptions && status.desktop_options) caption = @"Close options";
    if (button.action == Action::DesktopBorder && !status.desktop_view.border) caption = @"Show border";
    const uint32_t ink = !active ? (light_ ? 0x5d5d5d : 0xababab) :
        focused || primary ? 0x000000 : selected ? accent_ink : foreground;
    const double baseline = button.y + button.height / 2 + 10;
    if (glyph) {
      drawGlyph(context, glyph, fromTop(button.x + 16, button.y + (button.height - 32) / 2, 32, 32), ink);
      text(context, font_, caption, 27, button.x + 57, baseline, ink);
    } else {
      text(context, font_, caption, 30, button.x + button.width * 0.5, baseline, ink, Align::Center);
    }
  };
  for (const Button &button : buttons(status.page)) drawButton(button);
  if (desktop) {
    if (status.desktop_state == DesktopState::Live && status.desktop_options)
      for (const Button &button : kDesktopOptions) drawButton(button);
  } else {
    const Action selected = status.page == Page::Lens ? Action::Lens :
        status.page == Page::Tracking ? Action::Tracking : Action::Back;
    for (size_t i = 0; i < kDockButtons.size(); ++i)
      drawButton(kDockButtons[i], control_icons_[i], kDockButtons[i].action == selected);
  }
  CGContextRelease(context);

  id<MTLTexture> next = upload(device, pixels.data(), kRiftHomeWidth, kRiftHomeHeight);
  if (!next) return texture_;
  next.label = @"MacRiftVR headset menu";
  texture_ = next;
  status_ = status;
  next_update_ns_ = now + 250'000'000;
  next_hover_ns_ = now + 33'000'000;
  return texture_;
}

RiftTouchModels::RiftTouchModels(id<MTLDevice> device, id<MTLLibrary> library, const std::string &assets) {
  NSString *directory = @(assets.c_str());
  for (int hand = 0; hand < 2; ++hand) {
    NSString *name = hand == 0 ? @"touch-left" : @"touch-right";
    NSData *mesh = [NSData dataWithContentsOfFile:[directory stringByAppendingPathComponent:
        [name stringByAppendingPathExtension:@"mesh"]]];
    constexpr size_t stride = sizeof(float) * 8;
    if (mesh.length == 0 || mesh.length % (3 * stride) != 0) return;
    auto &part = meshes_[hand];
    part.vertices = [device newBufferWithBytes:mesh.bytes length:mesh.length options:MTLResourceStorageModeShared];
    part.count = mesh.length / stride;
    CGImageRef image = loadImage([directory stringByAppendingPathComponent:[name stringByAppendingPathExtension:@"png"]]);
    if (!part.vertices || !image) {
      if (image) CGImageRelease(image);
      return;
    }
    const NSUInteger width = CGImageGetWidth(image), height = CGImageGetHeight(image);
    std::vector<uint8_t> pixels(width * height * 4);
    CGContextRef context = raster(pixels.data(), width, height);
    if (context) {
      CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
      CGContextRelease(context);
      part.color = upload(device, pixels.data(), width, height);
    }
    CGImageRelease(image);
    if (!part.color) return;
  }
  MTLRenderPipelineDescriptor *pipeline = [MTLRenderPipelineDescriptor new];
  pipeline.vertexFunction = [library newFunctionWithName:@"touch_model_vertex"];
  pipeline.fragmentFunction = [library newFunctionWithName:@"touch_model_fragment"];
  pipeline.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm_sRGB;
  pipeline.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
  NSError *error = nil;
  pipeline_ = [device newRenderPipelineStateWithDescriptor:pipeline error:&error];
  if (!pipeline_) {
    logInfo("rift: could not initialize Touch models: %s", error.localizedDescription.UTF8String);
    return;
  }
  MTLDepthStencilDescriptor *depth = [MTLDepthStencilDescriptor new];
  depth.depthCompareFunction = MTLCompareFunctionLess;
  depth.depthWriteEnabled = YES;
  depth_state_ = [device newDepthStencilStateWithDescriptor:depth];
  constexpr NSUInteger width = 1440, height = 720;
  MTLTextureDescriptor *texture = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float
      width:width height:height mipmapped:NO];
  texture.storageMode = MTLStorageModePrivate;
  texture.usage = MTLTextureUsageRenderTarget;
  depth_ = [device newTextureWithDescriptor:texture];
  if (!depth_state_ || !depth_) return;
  texture.pixelFormat = MTLPixelFormatBGRA8Unorm_sRGB;
  texture.usage |= MTLTextureUsageShaderRead;
  color_ = [device newTextureWithDescriptor:texture];
}

id<MTLTexture> RiftTouchModels::render(id<MTLCommandBuffer> command, mvr_quat rotation,
                                     const mvr_vec3 (&eyes)[2], const mvr_controller_state (&hands)[2]) const {
  if (!ready() || !((hands[0].flags | hands[1].flags) & MVR_CONTROLLER_POSE_VALID)) return nil;
  MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
  pass.colorAttachments[0].texture = color_;
  pass.colorAttachments[0].loadAction = MTLLoadActionClear;
  pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
  pass.colorAttachments[0].storeAction = MTLStoreActionStore;
  pass.depthAttachment.texture = depth_;
  pass.depthAttachment.loadAction = MTLLoadActionClear;
  pass.depthAttachment.clearDepth = 1;
  pass.depthAttachment.storeAction = MTLStoreActionDontCare;
  id<MTLRenderCommandEncoder> encoder = [command renderCommandEncoderWithDescriptor:pass];
  [encoder setRenderPipelineState:pipeline_];
  [encoder setDepthStencilState:depth_state_];
  const mvr_quat inverse = quatConj(rotation);
  for (int eye = 0; eye < 2; ++eye) {
    const double width = color_.width * 0.5;
    [encoder setViewport:MTLViewport{eye * width, 0, width, static_cast<double>(color_.height), 0, 1}];
    for (int hand = 0; hand < 2; ++hand) {
      if (!(hands[hand].flags & MVR_CONTROLLER_POSE_VALID)) continue;
      const auto &grip = hands[hand].grip;
      const auto offset = quatRotate(inverse, grip.position - eyes[eye]);
      const auto pose = quatMul(inverse, grip.orientation);
      const float uniforms[3][4] = {
          {offset.x, offset.y, offset.z, kTouchViewTan}, {pose.x, pose.y, pose.z, pose.w},
          {grip.orientation.x, grip.orientation.y, grip.orientation.z, grip.orientation.w}};
      const auto &mesh = meshes_[hand];
      [encoder setVertexBuffer:mesh.vertices offset:0 atIndex:0];
      [encoder setVertexBytes:uniforms length:sizeof(uniforms) atIndex:1];
      [encoder setFragmentTexture:mesh.color atIndex:0];
      [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:mesh.count];
    }
  }
  [encoder endEncoding];
  return color_;
}

} // namespace metalvr
