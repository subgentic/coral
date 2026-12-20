//go:build windows

package main

import "embed"

//go:embed menu_icons/*.ico
var menuIconFS embed.FS

func menuIconBytes(id menuIconID) []byte {
	b, err := menuIconFS.ReadFile("menu_icons/" + string(id) + ".ico")
	if err != nil {
		return nil
	}
	return b
}
