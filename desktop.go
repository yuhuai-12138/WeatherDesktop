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
	procSetParent     = user32DLL.NewProc("SetParent")
	procGetSystemMetrics = user32DLL.NewProc("GetSystemMetrics")
	procIsWindow      = user32DLL.NewProc("IsWindow")
)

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

func getWorkerW() windows.HWND {
	progman := findWindow("Progman", "")
	if progman == 0 {
		return 0
	}
	// Ask Explorer to spawn the WorkerW host window.
	sendMessage(progman, 0x052C, 0, 0)
	foundWorkerW = 0
	procEnumWindows.Call(enumWindowsCallback, 0)
	if foundWorkerW != 0 {
		return foundWorkerW
	}
	return progman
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
