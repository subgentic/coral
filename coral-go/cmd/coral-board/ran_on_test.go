package main

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

func TestRanOnLineNamesTheBoxTheSlotAndTheWait(t *testing.T) {
	assert.Equal(t, "[coral] ran on epoch-go, slot 1 of 2, waited 12 s", ranOnText("epoch-go", 1, 2, 12*time.Second))
	assert.Equal(t, "[coral] ran on mac-heavy, waited 0 s", ranOnText("mac-heavy", 0, 0, 300*time.Millisecond), "no slot when it is not known")
}
