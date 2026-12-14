//go:build webview && darwin

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

int coralSilenceSelector(const char *sel);

static IMP coralOriginalNoResponder = NULL;

// NSResponder's noResponderFor: beeps for keyDown: and does nothing for other messages. The window is the last responder, so it is the
// one asked. Which messages to swallow is decided in Go (silenceUnhandledKey), where it is tested; the rest go to the original.
static void coralNoResponderFor(id self, SEL cmd, SEL eventSelector) {
    if (coralSilenceSelector(sel_getName(eventSelector))) return;
    if (coralOriginalNoResponder) ((void (*)(id, SEL, SEL))coralOriginalNoResponder)(self, cmd, eventSelector);
}

void coralInstallQuietKeys(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        SEL sel = @selector(noResponderFor:);
        Method inherited = class_getInstanceMethod([NSWindow class], sel);
        if (!inherited) return;
        coralOriginalNoResponder = method_getImplementation(inherited);
        class_replaceMethod([NSWindow class], sel, (IMP)coralNoResponderFor, method_getTypeEncoding(inherited));
    });
}
*/
import "C"
