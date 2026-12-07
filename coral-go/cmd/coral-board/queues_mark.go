package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"time"
)

func queuesMark(args []string) {
	if len(args) < 4 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues mark <name> <stage> --commit SHA [--ref LINK]")
		exitFn(1)
		return
	}
	name, stage := args[0], args[1]
	body := map[string]string{"stage": stage}
	for i := 2; i < len(args); i++ {
		if (args[i] != "--commit" && args[i] != "--ref") || i+1 == len(args) {
			fmt.Fprintln(os.Stderr, "Expected --commit SHA or --ref LINK")
			exitFn(1)
			return
		}
		key := args[i][2:]
		i++
		body[key] = args[i]
	}
	if body["commit"] == "" {
		fmt.Fprintln(os.Stderr, "--commit SHA is required")
		exitFn(1)
		return
	}
	data, status, err := apiCallRawAt("/api", "GET", "/queues/"+url.PathEscape(name)+"?type=deploys", nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not find the Deploys queue", err, status, data)
		return
	}
	var q queueDoc
	if json.Unmarshal(data, &q) != nil || q.Source == "" {
		fmt.Fprintln(os.Stderr, "Could not read the Deploys queue")
		exitFn(1)
		return
	}
	id, ok := q.Details["id"].(float64)
	if !ok || id < 1 || id != float64(int64(id)) {
		fmt.Fprintln(os.Stderr, "Could not read the Deploys queue ID")
		exitFn(1)
		return
	}
	data, status, err = apiCallRawAt("/api", "POST", "/merges/queues/"+strconv.FormatInt(int64(id), 10)+"/markers", body, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not record the marker", err, status, data)
		return
	}
	fmt.Printf("Recorded %s for %s at %s\n", stage, name, body["commit"])
}
