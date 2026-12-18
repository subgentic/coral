package main

import "testing"

func TestDefineDrainFlagsReachServer(t *testing.T) {
	for flag, want := range map[string]bool{"--drain": true, "--undrain": false} {
		s := &resStub{}
		runResource(t, s, "define", "mac", "--slots", "2", flag)
		found := false
		for i, r := range s.reqs {
			if r == "PUT /api/resources/mac" {
				found = true
				if s.bodies[i]["drained"] != want {
					t.Fatalf("%s: %v", flag, s.bodies[i])
				}
			}
		}
		if !found {
			t.Fatalf("no definition for %s: %v", flag, s.reqs)
		}
	}
}
