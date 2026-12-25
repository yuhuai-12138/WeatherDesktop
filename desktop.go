//go:build windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32DLL                      = windows.NewLazySystemDLL("user32.dll")
	kernel32DLL                    = windows.NewLazySystemDLL("kernel32.dll")
	procFindWindowW                = user32DLL.NewProc("FindWindowW")
	procFindWindowExW              = user32DLL.NewProc("FindWindowExW")
	procEnumWindows                = user32DLL.NewProc("EnumWindows")
	procSendMessageW               = user32DLL.NewProc("SendMessageW")
	procSetParent                  = user32DLL.NewProc("SetParent")
	procGetSystemMetrics           = user32DLL.NewProc("GetSystemMetrics")
	procIsWindow                   = user32DLL.NewProc("IsWindow")
	procIsWindowVisible            = user32DLL.NewProc("IsWindowVisible")
	procGetWindowRect              = user32DLL.NewProc("GetWindowRect")
	procGetDesktopWindow           = user32DLL.NewProc("GetDesktopWindow")
	procRedrawWindow               = user32DLL.NewProc("RedrawWindow")
	procPostMessageW               = user32DLL.NewProc("PostMessageW")
	procGetClassNameW              = user32DLL.NewProc("GetClassNameW")
	procGetWindowLongW             = user32DLL.NewProc("GetWindowLongW")
	procSetWindowLongW             = user32DLL.NewProc("SetWindowLongW")
	procGetWindowLongPtrW          = user32DLL.NewProc("GetWindowLongPtrW")
	procSetWindowLongPtrW          = user32DLL.NewProc("SetWindowLongPtrW")
	procGetForegroundWindow        = user32DLL.NewProc("GetForegroundWindow")
	procSetForegroundWindow        = user32DLL.NewProc("SetForegroundWindow")
	procGetWindowThreadProcessId   = user32DLL.NewProc("GetWindowThreadProcessId")
	procOpenProcess                = kernel32DLL.NewProc("OpenProcess")
	procCloseHandle                = kernel32DLL.NewProc("CloseHandle")
	procQueryFullProcessImageNameW = kernel32DLL.NewProc("QueryFullProcessImageNameW")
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
	wsExNoActivate = 0x08000000
	createNoWindow = 0x08000000
	processQueryLimitedInformation = 0x1000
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

func foregroundWindowClass() string {
	h, _, _ := procGetForegroundWindow.Call()
	if h == 0 {
		return ""
	}
	buf := make([]uint16, 256)
	n, _, _ := procGetClassNameW.Call(uintptr(h), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return syscall.UTF16ToString(buf[:n])
}

// windowProcessImage returns the lowercased executable path of the process
// that owns the given window ("" when it cannot be resolved).
func windowProcessImage(hwnd windows.HWND) string {
	var pid uint32
	procGetWindowThreadProcessId.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&pid)))
	if pid == 0 {
		return ""
	}
	h, _, _ := procOpenProcess.Call(processQueryLimitedInformation, 0, uintptr(pid))
	if h == 0 {
		return ""
	}
	defer procCloseHandle.Call(h)
	buf := make([]uint16, 32768)
	size := uint32(len(buf))
	ret, _, _ := procQueryFullProcessImageNameW.Call(h, 0,
		uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ret == 0 {
		return ""
	}
	return strings.ToLower(windows.UTF16ToString(buf[:size]))
}

// isDesktopForeground reports whether the user is effectively looking at the
// desktop: either the shell (Progman / WorkerW / SHELLDLL_DefView) is the
// foreground window, or the foreground window belongs to a live-wallpaper
// engine (Wallpaper Engine, Lively, ...), whose full-screen wallpaper IS the
// desktop — the ambience sound must keep playing alongside the wallpaper audio.
// Our own windows (the control panel the user is adjusting) also count:
// silencing the ambience exactly while the user plays with the sound settings
// made it impossible to hear any change.
func isDesktopForeground() bool {
	switch foregroundWindowClass() {
	case "", "Progman", "WorkerW", "SHELLDLL_DefView":
		return true
	}
	img := windowProcessImage(foregroundWindow())
	if img == "" {
		return false
	}
	if self, err := os.Executable(); err == nil && strings.ToLower(self) == img {
		return true
	}
	if wall := wallpaperEngineExe(); wall != "" && strings.ToLower(wall) == img {
		return true
	}
	base := img
	if i := strings.LastIndexByte(base, '\\'); i >= 0 {
		base = base[i+1:]
	}
	return strings.Contains(base, "wallpaper")
}

// GWL_EXSTYLE (-20), expressed as an unsigned Win32 index.
var exStyleIndex = func() uintptr {
	n := int32(-20)
	return uintptr(n)
}()

func getExStyle(hwnd windows.HWND) uintptr {
	if unsafe.Sizeof(uintptr(0)) == 4 {
		r, _, _ := procGetWindowLongW.Call(uintptr(hwnd), exStyleIndex)
		return r
	}
	r, _, _ := procGetWindowLongPtrW.Call(uintptr(hwnd), exStyleIndex)
	return r
}

func setExStyle(hwnd windows.HWND, value uintptr) {
	if unsafe.Sizeof(uintptr(0)) == 4 {
		procSetWindowLongW.Call(uintptr(hwnd), exStyleIndex, value)
		return
	}
	procSetWindowLongPtrW.Call(uintptr(hwnd), exStyleIndex, value)
}

// setNoActivate keeps the click-through overlay from ever taking foreground
// focus. Wallpaper Engine and the desktop WorkerW use this style too; without
// it ShowWindow/SetParent can make the full-screen overlay the foreground
// window, and Wallpaper Engine pauses live wallpapers on full-screen focus.
func setNoActivate(hwnd unsafe.Pointer) {
	if hwnd == nil {
		return
	}
	h := windows.HWND(hwnd)
	if ex := getExStyle(h); ex&wsExNoActivate == 0 {
		setExStyle(h, ex|wsExNoActivate)
	}
}

func foregroundWindow() windows.HWND {
	r, _, _ := procGetForegroundWindow.Call()
	return windows.HWND(r)
}

// wallpaperEngineExe returns the running Wallpaper Engine executable path by
// looking up the process that owns its WPEEventWindow.
func wallpaperEngineExe() string {
	hwnd := findWindow("WPEEventWindow", "")
	if hwnd == 0 {
		return ""
	}
	var pid uint32
	procGetWindowThreadProcessId.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&pid)))
	if pid == 0 {
		return ""
	}
	h, _, _ := procOpenProcess.Call(processQueryLimitedInformation, 0, uintptr(pid))
	if h == 0 {
		return ""
	}
	defer procCloseHandle.Call(h)
	buf := make([]uint16, 32768)
	size := uint32(len(buf))
	ret, _, _ := procQueryFullProcessImageNameW.Call(h, 0,
		uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ret == 0 {
		return ""
	}
	return windows.UTF16ToString(buf[:size])
}

// wakeWallpaperEngine asks Wallpaper Engine to resume via its documented
// `-control play` CLI. Changing the desktop layer can otherwise leave its
// renderer paused until the user clicks the desktop.
func wakeWallpaperEngine() {
	exe := wallpaperEngineExe()
	if exe == "" {
		return
	}
	go func() {
		cmd := exec.Command(exe, "-control", "play")
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
		_ = cmd.Run()
	}()
}

// refreshDesktop wakes up live wallpapers after our window changes desktop
// layer. It does what clicking the desktop does, but without moving the cursor
// or stealing the user's click, and also resumes Wallpaper Engine if needed.
func refreshDesktop(overlayHWND unsafe.Pointer) {
	foreground := foregroundWindow()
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
	// Wails/WebView2 can still hand focus to our full-screen overlay via
	// SetForegroundWindow even with WS_EX_NOACTIVATE. Because we own that
	// foreground window, we can release it back to the desktop here so
	// Wallpaper Engine does not pause on a "full-screen app" taking focus.
	if overlayHWND != nil && foreground == windows.HWND(overlayHWND) {
		procSetForegroundWindow.Call(0)
		if foregroundWindow() == windows.HWND(overlayHWND) && defView != 0 {
			procSetForegroundWindow.Call(uintptr(defView))
		}
	}
	// Only ask Wallpaper Engine to resume when the desktop was active (or our
	// overlay had taken focus); avoid overriding a deliberate manual pause while
	// the user is working in another app.
	if foreground == 0 || foreground == progman || foreground == defView ||
		(overlayHWND != nil && windows.HWND(overlayHWND) == foreground) {
		wakeWallpaperEngine()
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
	// WS_EX_NOACTIVATE must be set before reparenting/showing, otherwise the
	// full-screen overlay can become the foreground window and pause Wallpaper Engine.
	setNoActivate(hwnd)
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
