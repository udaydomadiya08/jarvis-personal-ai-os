#import <Cocoa/Cocoa.h>

@interface SundayOverlayView : NSView
@property (nonatomic, strong) NSDictionary *spec;
@end

@implementation SundayOverlayView
- (NSColor *)colorFromName:(NSString *)name {
    NSString *c = [(name ?: @"cyan") lowercaseString];
    if ([c isEqualToString:@"green"]) return [NSColor colorWithCalibratedRed:0.18 green:0.88 blue:0.48 alpha:0.95];
    if ([c isEqualToString:@"amber"] || [c isEqualToString:@"yellow"]) return [NSColor colorWithCalibratedRed:1.0 green:0.76 blue:0.16 alpha:0.95];
    if ([c isEqualToString:@"red"]) return [NSColor colorWithCalibratedRed:1.0 green:0.30 blue:0.30 alpha:0.95];
    return [NSColor colorWithCalibratedRed:0.22 green:0.78 blue:1.0 alpha:0.95];
}

- (CGFloat)resolveVal:(NSNumber *)num defaultFrac:(CGFloat)def maxVal:(CGFloat)maxVal {
    double v = num ? [num doubleValue] : def;
    if (v >= 0.0 && v <= 1.0) return (CGFloat)v * maxVal;
    return (CGFloat)v;
}

- (void)drawRect:(NSRect)dirtyRect {
    [super drawRect:dirtyRect];
    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGSize sz = self.bounds.size;
    NSColor *color = [self colorFromName:self.spec[@"color"]];
    NSString *kind = [(self.spec[@"type"] ?: @"ring") lowercaseString];

    CGFloat px = [self resolveVal:self.spec[@"x"] defaultFrac:0.5 maxVal:sz.width];
    CGFloat pyTop = [self resolveVal:self.spec[@"y"] defaultFrac:0.5 maxVal:sz.height];
    CGFloat py = sz.height - pyTop;

    CGContextSetStrokeColorWithColor(ctx, color.CGColor);
    CGContextSetFillColorWithColor(ctx, [color colorWithAlphaComponent:0.15].CGColor);
    CGContextSetLineWidth(ctx, 4.5);
    CGContextSetShadowWithColor(ctx, CGSizeZero, 10.0, color.CGColor);

    if ([kind isEqualToString:@"box"]) {
        CGFloat bw = [self resolveVal:self.spec[@"w"] defaultFrac:0.15 maxVal:sz.width];
        CGFloat bh = [self resolveVal:self.spec[@"h"] defaultFrac:0.08 maxVal:sz.height];
        CGRect r = CGRectMake(px, py - bh, bw, bh);
        CGPathRef path = CGPathCreateWithRoundedRect(r, 12, 12, NULL);
        CGContextAddPath(ctx, path);
        CGContextDrawPath(ctx, kCGPathFillStroke);
        CGPathRelease(path);
    } else if ([kind isEqualToString:@"arrow"]) {
        CGFloat x2 = [self resolveVal:self.spec[@"x2"] defaultFrac:0.6 maxVal:sz.width];
        CGFloat y2 = sz.height - [self resolveVal:self.spec[@"y2"] defaultFrac:0.6 maxVal:sz.height];
        CGContextMoveToPoint(ctx, px, py);
        CGContextAddLineToPoint(ctx, x2, y2);
        CGContextStrokePath(ctx);
        double angle = atan2(y2 - py, x2 - px);
        CGFloat head = 18.0;
        CGContextMoveToPoint(ctx, x2, y2);
        CGContextAddLineToPoint(ctx, x2 - head * cos(angle - M_PI / 6.0), y2 - head * sin(angle - M_PI / 6.0));
        CGContextMoveToPoint(ctx, x2, y2);
        CGContextAddLineToPoint(ctx, x2 - head * cos(angle + M_PI / 6.0), y2 - head * sin(angle + M_PI / 6.0));
        CGContextStrokePath(ctx);
    } else if ([kind isEqualToString:@"ring"]) {
        CGFloat rad = self.spec[@"radius"] ? [self.spec[@"radius"] doubleValue] : 46.0;
        CGRect r = CGRectMake(px - rad, py - rad, rad * 2.0, rad * 2.0);
        CGContextAddEllipseInRect(ctx, r);
        CGContextDrawPath(ctx, kCGPathFillStroke);
    }

    NSString *lbl = self.spec[@"label"];
    if ([lbl isKindOfClass:[NSString class]] && lbl.length > 0) {
        NSDictionary *attrs = @{
            NSFontAttributeName: [NSFont boldSystemFontOfSize:18.0],
            NSForegroundColorAttributeName: [NSColor whiteColor]
        };
        NSSize tsz = [lbl sizeWithAttributes:attrs];
        CGFloat pw = tsz.width + 24.0;
        CGFloat ph = tsz.height + 12.0;
        CGFloat lx = fmin(fmax(16.0, px - pw / 2.0), sz.width - pw - 16.0);
        CGFloat ly = fmin(fmax(16.0, py + 54.0), sz.height - ph - 16.0);
        CGRect pr = CGRectMake(lx, ly, pw, ph);
        CGContextSetShadowWithColor(ctx, CGSizeZero, 0.0, NULL);
        CGContextSetFillColorWithColor(ctx, [NSColor colorWithCalibratedWhite:0.08 alpha:0.88].CGColor);
        CGPathRef ppath = CGPathCreateWithRoundedRect(pr, 10, 10, NULL);
        CGContextAddPath(ctx, ppath);
        CGContextFillPath(ctx);
        CGPathRelease(ppath);
        [lbl drawAtPoint:NSMakePoint(lx + 12.0, ly + 6.0) withAttributes:attrs];
    }
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) return 1;
        NSData *data = [[NSString stringWithUTF8String:argv[1]] dataUsingEncoding:NSUTF8StringEncoding];
        NSError *err = nil;
        NSDictionary *spec = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
        if (![spec isKindOfClass:[NSDictionary class]]) return 1;

        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        NSScreen *screen = [NSScreen mainScreen];
        if (!screen) return 0;
        NSRect frame = screen.frame;

        NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                                   styleMask:NSWindowStyleMaskBorderless
                                                     backing:NSBackingStoreBuffered
                                                       defer:NO];
        [win setLevel:NSScreenSaverWindowLevel];
        [win setOpaque:NO];
        [win setBackgroundColor:[NSColor clearColor]];
        [win setIgnoresMouseEvents:YES];
        [win setHasShadow:NO];
        [win setCollectionBehavior:NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary];

        SundayOverlayView *view = [[SundayOverlayView alloc] initWithFrame:NSMakeRect(0, 0, frame.size.width, frame.size.height)];
        view.spec = spec;
        [win setContentView:view];
        [win orderFrontRegardless];

        int ms = spec[@"durationMs"] ? [spec[@"durationMs"] intValue] : 4500;
        if (ms < 800) ms = 800;
        if (ms > 15000) ms = 15000;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)ms * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            [win close];
            [app terminate:nil];
        });
        [app run];
    }
    return 0;
}
