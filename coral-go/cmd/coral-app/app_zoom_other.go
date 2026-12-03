//go:build webview && !darwin

package main

// appZoomNative: only the Mac window is zoomed from the page's Text size. A WebView2 (Windows) window zooms itself with Ctrl + and - and keeps its
// zoom between starts, so the page gets no _coralAppZoom there and keeps its own text-size path; WebKitGTK (Linux) likewise.
const appZoomNative = false

func setAppZoom(float64) {}
