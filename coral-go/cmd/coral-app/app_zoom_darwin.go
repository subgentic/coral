//go:build webview && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework WebKit

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

static WKWebView* findWebView(NSView *v) {
    if ([v isKindOfClass:[WKWebView class]]) return (WKWebView *)v;
    for (NSView *s in [v subviews]) {
        WKWebView *w = findWebView(s);
        if (w) return w;
    }
    return nil;
}

static WKWebView* appWebView() {
    NSWindow *window = [[NSApplication sharedApplication] keyWindow];
    if (!window) window = [[NSApplication sharedApplication] mainWindow];
    if (!window) for (NSWindow *w in [[NSApplication sharedApplication] windows]) { if ([w isVisible]) { window = w; break; } }
    return window ? findWebView([window contentView]) : nil;
}

// kDragRegionHeight (titlebar_darwin.go) is in points: the page's top bar grows with the zoom, so does the strip that drags the window.
extern double coralDragScale;
double coralDragScale = 1.0;

void coralSetAppZoom(double factor) {
    dispatch_async(dispatch_get_main_queue(), ^{
        WKWebView *wk = appWebView();
        if (!wk) return;
        if (@available(macOS 11.0, *)) { wk.pageZoom = factor; }
        coralDragScale = factor;
    });
}

// coralEvalInWebView runs a short JS snippet inside the active WKWebView on the main queue (menu_darwin.go, task #26878).
void coralEvalInWebView(const char *js) {
    NSString *code = [NSString stringWithUTF8String:js];
    dispatch_async(dispatch_get_main_queue(), ^{
        WKWebView *wk = appWebView();
        if (wk) [wk evaluateJavaScript:code completionHandler:nil];
    });
}

// The View menu: Actual Size, Zoom In, Zoom Out. Each one asks the page (which owns the size, saves it and draws the control); the page's own
// handler for the keys is the backup when no menu is there.
@interface CoralZoomTarget : NSObject
- (void)zoomIn:(id)sender;
- (void)zoomOut:(id)sender;
- (void)zoomReset:(id)sender;
@end
@implementation CoralZoomTarget
- (void)run:(NSString *)js { WKWebView *wk = appWebView(); if (wk) [wk evaluateJavaScript:js completionHandler:nil]; }
- (void)zoomIn:(id)sender { [self run:@"window.__coralTextSize && window.__coralTextSize.step(1)"]; }
- (void)zoomOut:(id)sender { [self run:@"window.__coralTextSize && window.__coralTextSize.step(-1)"]; }
- (void)zoomReset:(id)sender { [self run:@"window.__coralTextSize && (window.__coralTextSize.reset ? window.__coralTextSize.reset() : window.__coralTextSize.set(100))"]; } // reset: an open HTML preview takes Actual Size (task #24686)
@end

static CoralZoomTarget *zoomTarget;

void coralSetupViewMenu() {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSMenu *mainMenu = [[NSApplication sharedApplication] mainMenu];
        if (!mainMenu) { mainMenu = [[NSMenu alloc] initWithTitle:@""]; [NSApp setMainMenu:mainMenu]; }
        zoomTarget = [[CoralZoomTarget alloc] init];
        NSMenuItem *viewItem = [[NSMenuItem alloc] initWithTitle:@"View" action:nil keyEquivalent:@""];
        NSMenu *view = [[NSMenu alloc] initWithTitle:@"View"];
        NSMenuItem *reset = [view addItemWithTitle:@"Actual Size" action:@selector(zoomReset:) keyEquivalent:@"0"];
        NSMenuItem *in = [view addItemWithTitle:@"Zoom In" action:@selector(zoomIn:) keyEquivalent:@"+"];
        NSMenuItem *inAlt = [view addItemWithTitle:@"Zoom In" action:@selector(zoomIn:) keyEquivalent:@"="];
        NSMenuItem *out = [view addItemWithTitle:@"Zoom Out" action:@selector(zoomOut:) keyEquivalent:@"-"];
        for (NSMenuItem *m in @[reset, in, inAlt, out]) m.target = zoomTarget;
        inAlt.hidden = YES; // the key without Shift: the same item as Zoom In
        [viewItem setSubmenu:view];
        [mainMenu addItem:viewItem];
    });
}
*/
import "C"

const appZoomNative = true

func setAppZoom(f float64) { C.coralSetAppZoom(C.double(f)) }

func installViewMenu() { C.coralSetupViewMenu() }
