//go:build webview

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa

#import <Cocoa/Cocoa.h>
#include <stdlib.h>

extern void coralEvalInWebView(const char *js);
@interface CoralFindTarget : NSObject
- (void)coralFind:(id)sender;
- (void)coralFindNext:(id)sender;
- (void)coralFindPrev:(id)sender;
@end
@implementation CoralFindTarget
- (void)coralFind:(id)sender { coralEvalInWebView("window.__coralFind ? window.__coralFind.open() : (window.toggleChatFind && window.toggleChatFind())"); }
- (void)coralFindNext:(id)sender { coralEvalInWebView("window.__coralFind && window.__coralFind.step(1)"); }
- (void)coralFindPrev:(id)sender { coralEvalInWebView("window.__coralFind && window.__coralFind.step(-1)"); }
@end
static CoralFindTarget *coralFindTarget;
static NSMenu *coralEditMenu;

// setupEditMenu creates a standard Edit menu so that Cmd+A, Cmd+C, Cmd+V, Cmd+X
// work inside the WKWebView. Without this menu, macOS doesn't route those
// keyboard shortcuts to the web content.
void setupEditMenu() {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSMenu *mainMenu = [[NSApplication sharedApplication] mainMenu];
        if (!mainMenu) {
            mainMenu = [[NSMenu alloc] initWithTitle:@""];
            [NSApp setMainMenu:mainMenu];
        }

        // Edit menu
        NSMenuItem *editMenuItem = [[NSMenuItem alloc] initWithTitle:@"Edit" action:nil keyEquivalent:@""];
        NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];

        [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
        [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
        [editMenu addItem:[NSMenuItem separatorItem]];
        [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
        [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
        [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
        [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];

        [editMenuItem setSubmenu:editMenu];
        [mainMenu addItem:editMenuItem];
        coralEditMenu = editMenu;
    });
}

void coralAddEditMenuItem(const char *title, const char *key, const char *action, int target) {
    NSString *t = [NSString stringWithUTF8String:title], *k = [NSString stringWithUTF8String:key], *a = [NSString stringWithUTF8String:action];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!coralEditMenu) return;
        if ([t isEqualToString:@"-"]) { [coralEditMenu addItem:[NSMenuItem separatorItem]]; return; }
        NSMenuItem *it = [coralEditMenu addItemWithTitle:t action:NSSelectorFromString(a) keyEquivalent:k];
        if (target == 3) {
            if (!coralFindTarget) coralFindTarget = [[CoralFindTarget alloc] init];
            [it setTarget:coralFindTarget];
        }
    });
}

// The App and Window menus (task #25902): the items app_menus.go lists, added in order on the main queue after Edit and View. The App menu goes first, where macOS
// shows the app's menu; the Window menu is the one macOS lists the open windows in.
extern void coralGoQuit(void);
@interface CoralQuitTarget : NSObject
- (void)coralQuit:(id)sender;
@end
@implementation CoralQuitTarget
- (void)coralQuit:(id)sender { coralGoQuit(); }
@end
static CoralQuitTarget *coralQuitTarget;
static NSMenu *coralMenus[8];

void coralBeginMenu(int i, const char *title, int role) {
    NSString *t = [NSString stringWithUTF8String:title];
    dispatch_async(dispatch_get_main_queue(), ^{
        NSMenu *mainMenu = [[NSApplication sharedApplication] mainMenu];
        if (!mainMenu) { mainMenu = [[NSMenu alloc] initWithTitle:@""]; [NSApp setMainMenu:mainMenu]; }
        NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:t action:nil keyEquivalent:@""];
        NSMenu *m = [[NSMenu alloc] initWithTitle:t];
        [item setSubmenu:m];
        if (role == 1) [mainMenu insertItem:item atIndex:0]; else [mainMenu addItem:item];
        if (role == 2) [NSApp setWindowsMenu:m];
        coralMenus[i] = m;
    });
}

void coralAddMenuItem(int i, const char *title, const char *key, int option, const char *action, int target) {
    NSString *t = [NSString stringWithUTF8String:title], *k = [NSString stringWithUTF8String:key], *a = [NSString stringWithUTF8String:action];
    dispatch_async(dispatch_get_main_queue(), ^{
        NSMenu *m = coralMenus[i];
        if (!m) return;
        if ([t isEqualToString:@"-"]) { [m addItem:[NSMenuItem separatorItem]]; return; }
        NSMenuItem *it = [m addItemWithTitle:t action:NSSelectorFromString(a) keyEquivalent:k];
        if (option) [it setKeyEquivalentModifierMask:NSEventModifierFlagCommand | NSEventModifierFlagOption];
        if (target == 1) [it setTarget:NSApp];
        if (target == 2) { if (!coralQuitTarget) coralQuitTarget = [[CoralQuitTarget alloc] init]; [it setTarget:coralQuitTarget]; }
    });
}
*/
import "C"

import "unsafe"

func installEditMenu() {
	C.setupEditMenu()
	for _, it := range macEditFindItems() {
		title, key, action := C.CString(it.Title), C.CString(it.Key), C.CString(it.Action)
		C.coralAddEditMenuItem(title, key, action, C.int(it.Target))
		C.free(unsafe.Pointer(title))
		C.free(unsafe.Pointer(key))
		C.free(unsafe.Pointer(action))
	}
}

// installAppMenus adds the App and Window menus (task #25902). Called after installViewMenu: the Window menu comes after View.
func installAppMenus() {
	cs := func(s string) *C.char { return C.CString(s) }
	for i, m := range macAppMenus() {
		role := 0
		switch m.Role {
		case "app":
			role = 1
		case "window":
			role = 2
		}
		t := cs(m.Title)
		C.coralBeginMenu(C.int(i), t, C.int(role))
		C.free(unsafe.Pointer(t))
		for _, it := range m.Items {
			title, key, action := cs(it.Title), cs(it.Key), cs(it.Action)
			opt := 0
			if it.Option {
				opt = 1
			}
			C.coralAddMenuItem(C.int(i), title, key, C.int(opt), action, C.int(it.Target))
			C.free(unsafe.Pointer(title))
			C.free(unsafe.Pointer(key))
			C.free(unsafe.Pointer(action))
		}
	}
}
