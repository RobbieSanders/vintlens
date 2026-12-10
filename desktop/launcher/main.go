//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

func report() {
	title, _ := syscall.UTF16PtrFromString("VintLens")
	msg, _ := syscall.UTF16PtrFromString("VintLens could not start. Extract the entire ZIP to one folder, then open VintLens.exe.")
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(msg)), uintptr(unsafe.Pointer(title)), 16)
}

func main() {
	executable, err := os.Executable()
	if err != nil {
		report()
		return
	}
	dir := filepath.Dir(executable)
	vlc := filepath.Join(dir, "vlc")
	// Keep panel credentials out of process arguments. Only the embedded player receives them.
	cmd := exec.Command(filepath.Join(dir, "runtime", "bin", "javaw.exe"),
		"-Djna.library.path="+vlc, "-jar", filepath.Join(dir, "VintLens.jar"))
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "PATH="+vlc+";"+os.Getenv("PATH"), "VLC_PLUGIN_PATH="+filepath.Join(vlc, "plugins"))
	if err := cmd.Start(); err != nil {
		report()
	}
}
