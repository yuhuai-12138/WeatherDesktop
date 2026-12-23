//go:build windows

package main

import (
	"errors"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32DLL         = windows.NewLazySystemDLL("user32.dll")
	procFindWindowW   = user32DLL.NewProc("FindWindowW")
	procFindWindowExW = user32DLL.NewProc("FindWindowExW")
	procEnumWindows   = user32DLL.NewProc("EnumWindows")
	procSendMessageW  = user32DLL.NewProc("SendMessageW")
	procSetParent        = user32DLL.NewProc("SetParent")
	procGetSystemMetrics = user32DLL.NewProc("GetSystemMetrics")
	procIsWindow         = user32DLL.NewProc("IsWindow")
	procIsWindowVisible  = user32DLL.NewProc("IsWindowVisible")
	procGetWindowRect    = user32DLL.NewProc("GetWindowRect")
	procGetDesktopWindow  = user32DLL.NewProc("GetDesktopWindow")
	procRedrawWindow     = user32DLL.NewProc("RedrawWindow")
	procPostMessageW     = user32DLL.NewProc("PostMessageW")
)

const (
	rdwInvalidate  = 0x0001
	rdwAllChildren = 0x0080
	rdwUpdateNow   = 0x0100
	wmActivate     = 0x0006
	waActive       = 1
	// 0x052C asks Explorer to spawn a fresh WorkerW. Sending it rebuilds the
	// desktop layer and makes live wallpaper engines (Wallpaper Engine etc.)
	// pause until the user clicks the desktop, so it is only a last resort.
	wmSpawnWorkerW = 0x052C
)

type winRect struct {
	left, top, right, bottom int32
}

func getWindowRect(hwnd windows.HWND, r *winRect) bool {
	ret, _, _ := procGetWindowRect.Call(uintptr(hwnd), uintptr(unsafe.Pointer(r)))
	return ret != 0
}

func isWindowVisible(hwnd windows.HWND) bool {
	r, _, _ := procIsWindowVisible.Call(uintptr(hwnd))
	return r != 0
}

// windowVisible reports whether an existing native window is actually shown.
// A startup race can leave the overlay alive but hidden while the process runs.
func windowVisible(hwnd unsafe.Pointer) bool {
	if hwnd == nil {
		return false
	}
	return isWindowVisible(windows.HWND(hwnd))
}

func getDesktopWindow() windows.HWND {
	r, _, _ := procGetDesktopWindow.Call()
	return windows.HWND(r)
}

func postMessage(hwnd windows.HWND, msg uint32, wParam, lParam uintptr) {
	_, _, _ = procPostMessageW.Call(uintptr(hwnd), uintptr(msg), wParam, lParam)
}

// refreshDesktop wakes up live wallpapers after our window changes desktop
// layer. It does what clicking the desktop does, but without moving the cursor
// or stealing the user's click.
func refreshDesktop() {
	procRedrawWindow.Call(
		uintptr(getDesktopWindow()), 0, 0,
		rdwInvalidate|rdwAllChildren|rdwUpdateNow)
	progman := findWindow("Progman", "")
	if progman == 0 {
		return
	}
	defView := findWindowEx(progman, 0, "SHELLDLL_DefView", "")
	if defView != 0 {
		// Tell the shell (and wallpaper engines watching it) the desktop is active.
		postMessage(defView, wmActivate, waActive, 0)
	}
}

// isWindow reports whether the native HWND still exists. Explorer restarts,
// display changes, a power loss or a crashed WebView2 renderer can destroy the
// overlay without terminating the Go process, leaving the app running with no
// visible weather effect.
func isWindow(hwnd unsafe.Pointer) bool {
	if hwnd == nil {
		return false
	}
	r, _, _ := procIsWindow.Call(uintptr(hwnd))
	return r != 0
}

func primaryScreenSize() (int, int) {
	w, _, _ := procGetSystemMetrics.Call(0) // SM_CXSCREEN
	h, _, _ := procGetSystemMetrics.Call(1) // SM_CYSCREEN
	return int(w), int(h)
}

func findWindow(class, name string) windows.HWND {
	var c, n *uint16
	if class != "" {
		c = windows.StringToUTF16Ptr(class)
	}
	if name != "" {
		n = windows.StringToUTF16Ptr(name)
	}
	h, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(c)), uintptr(unsafe.Pointer(n)))
	return windows.HWND(h)
}

func findWindowEx(parent, child windows.HWND, class, name string) windows.HWND {
	var c, n *uint16
	if class != "" {
		c = windows.StringToUTF16Ptr(class)
	}
	if name != "" {
		n = windows.StringToUTF16Ptr(name)
	}
	h, _, _ := procFindWindowExW.Call(
		uintptr(parent), uintptr(child), uintptr(unsafe.Pointer(c)), uintptr(unsafe.Pointer(n)))
	return windows.HWND(h)
}

func sendMessage(hwnd windows.HWND, msg uint32, wParam, lParam uintptr) uintptr {
	r, _, _ := procSendMessageW.Call(uintptr(hwnd), uintptr(msg), wParam, lParam)
	return r
}

func setParent(hwnd, parent windows.HWND) bool {
	r, _, _ := procSetParent.Call(uintptr(hwnd), uintptr(parent))
	return r != 0
}

var enumWindowsCallback = syscall.NewCallback(func(hwnd uintptr, lparam uintptr) uintptr {
	parent := windows.HWND(lparam)
	defView := findWindowEx(windows.HWND(hwnd), 0, "SHELLDLL_DefView", "")
	if defView != 0 {
		worker := findWindowEx(0, windows.HWND(hwnd), "WorkerW", "")
		if worker != 0 {
			foundWorkerW = worker
		}
	}
	_ = parent
	return 1
})

var foundWorkerW windows.HWND

// desktopWorkerW returns the full-screen WorkerW hosted by Progman. Live
// wallpaper engines render into exactly this layer, so reusing it keeps the
// desktop hierarchy untouched when we embed our overlay.
func desktopWorkerW(progman windows.HWND) windows.HWND {
	sw, sh := primaryScreenSize()
	minW, minH := sw*8/10, sh*8/10
	child := windows.HWND(0)
	for {
		child = findWindowEx(progman, child, "WorkerW", "")
		if child == 0 {
			return 0
		}
		var r winRect
		if isWindowVisible(child) && getWindowRect(child, &r) &&
			int(r.right-r.left) >= minW && int(r.bottom-r.top) >= minH {
			return child
		}
	}
}

func getWorkerW() windows.HWND {
	progman := findWindow("Progman", "")
	if progman == 0 {
		return 0
	}
	// 1) Prefer the wallpaper layer that already exists. Never rebuild it.
	if w := desktopWorkerW(progman); w != 0 {
		return w
	}
	// 2) Classic top-level WorkerW next to a SHELLDLL_DefView host.
	foundWorkerW = 0
	procEnumWindows.Call(enumWindowsCallback, 0)
	if foundWorkerW != 0 {
		return foundWorkerW
	}
	// 3) Last resort: ask Explorer to spawn the host, then look again.
	sendMessage(progman, wmSpawnWorkerW, 0, 0)
	if w := desktopWorkerW(progman); w != 0 {
		return w
	}
	foundWorkerW = 0
	procEnumWindows.Call(enumWindowsCallback, 0)
	return foundWorkerW
}

func attachToDesktop(hwnd unsafe.Pointer) error {
	target := getWorkerW()
	if target == 0 {
		return errors.New("WorkerW not found")
	}
	if !setParent(windows.HWND(hwnd), target) {
		return errors.New("SetParent(attach) failed")
	}
	return nil
}

func detachFromDesktop(hwnd unsafe.Pointer) error {
	if !setParent(windows.HWND(hwnd), 0) {
		return errors.New("SetParent(detach) failed")
	}
	return nil
}
