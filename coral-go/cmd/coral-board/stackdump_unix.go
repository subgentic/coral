//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/pprof"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/safego"
)

// installStackDump makes `kill -USR1 <pid>` write every goroutine's stack to a file in the run logs folder and go on running (task #27645: a claim --run that sat at 150% CPU for 40 min
// could not be looked into, because sample cannot attach to the signed app's binary and SIGQUIT ends the process). The file's path is printed on stderr, which a run tees into its log.
// stackDumped, when a test sets it, is told each dump's path.
var stackDumped chan string

func installStackDump() {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGUSR1)
	go func() {
		defer safego.Recover("coral-board/stackdump")
		for range ch {
			path, err := writeStackDump(runLogDir())
			if err != nil {
				fmt.Fprintln(os.Stderr, "[coral] could not write the stack dump: "+err.Error())
				continue
			}
			fmt.Fprintln(os.Stderr, "[coral] stacks of every goroutine written to "+path)
			if stackDumped != nil {
				stackDumped <- path
			}
		}
	}()
}

// writeStackDump writes the goroutine stacks to stack-<pid>-<time>.txt in dir (not a .log: pruning run logs leaves it).
func writeStackDump(dir string) (string, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, fmt.Sprintf("stack-%d-%s.txt", os.Getpid(), time.Now().UTC().Format("20060102T150405Z")))
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if err := pprof.Lookup("goroutine").WriteTo(f, 2); err != nil {
		return "", err
	}
	return path, nil
}
