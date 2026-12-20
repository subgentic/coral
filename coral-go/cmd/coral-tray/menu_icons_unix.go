//go:build !windows

package main

import "embed"

//go:embed menu_icons/*.png
var menuIconFS embed.FS

func menuIconBytes(id menuIconID) []byte {
	b, err := menuIconFS.ReadFile("menu_icons/" + string(id) + ".png")
	if err != nil {
		return nil
	}
	return b
}
