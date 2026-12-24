//go:build webview && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework WebKit

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

static WKWebView* coralVisFindWebView(NSView *v) {
    if ([v isKindOfClass:[WKWebView class]]) return (WKWebView *)v;
    for (NSView *s in [v subviews]) {
        WKWebView *w = coralVisFindWebView(s);
        if (w) return w;
    }
    return nil;
}

// coralWatchVisibility tells the page when its window is on screen (task #28949). WKWebView can report document.hidden=true for good (#28008), so the page
// cannot use it in the app; the window's own occlusion state is the real signal: it says "not visible" for a minimised window, a window sent to the tray
// and a window fully covered by others. The page keeps window.__coralAppVisible (unset until the first change, which the page reads as visible) and
// fires coral:app-visibility. It runs the snippet on the notifying window's own web view: a minimised window is neither key nor main.
void coralWatchVisibility() {
    dispatch_async(dispatch_get_main_queue(), ^{
        [[NSNotificationCenter defaultCenter] addObserverForName:NSWindowDidChangeOcclusionStateNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
            NSWindow *win = note.object;
            if (![win isKindOfClass:[NSWindow class]]) return;
            WKWebView *wk = coralVisFindWebView([win contentView]);
            if (!wk) return;
            int visible = ([win occlusionState] & NSWindowOcclusionStateVisible) ? 1 : 0;
            NSString *js = [NSString stringWithFormat:@"window.__coralAppVisible=%s;window.dispatchEvent(new CustomEvent('coral:app-visibility',{detail:{visible:%s}}))", visible ? "true" : "false", visible ? "true" : "false"];
            [wk evaluateJavaScript:js completionHandler:nil];
        }];
    });
}
*/
import "C"

// watchWindowVisibility starts the window-visible signal for the page (see coralWatchVisibility).
func watchWindowVisibility() { C.coralWatchVisibility() }

func init() { watchWindowVisibility() }
