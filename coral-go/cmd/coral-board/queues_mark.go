package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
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
	id, ok := deploysQueueID(name)
	if !ok {
		return
	}
	data, status, err := apiCallRawAt("/api", "POST", "/merges/queues/"+strconv.FormatInt(id, 10)+"/markers", body, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not record the marker", err, status, data)
		return
	}
	fmt.Printf("Recorded %s for %s at %s\n", stage, name, body["commit"])
}

// deploysQueueID finds a Deploys queue by name; false means the failure was already printed.
func deploysQueueID(name string) (int64, bool) {
	data, status, err := apiCallRawAt("/api", "GET", "/queues/"+url.PathEscape(name)+"?type=deploys", nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not find the Deploys queue", err, status, data)
		return 0, false
	}
	var q queueDoc
	if json.Unmarshal(data, &q) != nil || q.Source == "" {
		fmt.Fprintln(os.Stderr, "Could not read the Deploys queue")
		exitFn(1)
		return 0, false
	}
	id, ok := q.Details["id"].(float64)
	if !ok || id < 1 || id != float64(int64(id)) {
		fmt.Fprintln(os.Stderr, "Could not read the Deploys queue ID")
		exitFn(1)
		return 0, false
	}
	return int64(id), true
}

func taskNumber(s string) (int64, bool) {
	n, err := strconv.ParseInt(strings.TrimPrefix(s, "#"), 10, 64)
	return n, err == nil && n > 0
}

// queuesHold: coral-board queues hold <name> <item> --reason TEXT. The item is a task number.
func queuesHold(args []string) {
	if len(args) != 4 || args[2] != "--reason" || strings.TrimSpace(args[3]) == "" {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues hold <name> <item> --reason TEXT")
		exitFn(1)
		return
	}
	task, ok := taskNumber(args[1])
	if !ok {
		fmt.Fprintln(os.Stderr, "The item is a task number")
		exitFn(1)
		return
	}
	id, ok := deploysQueueID(args[0])
	if !ok {
		return
	}
	data, status, err := apiCallRawAt("/api", "POST", "/merges/queues/"+strconv.FormatInt(id, 10)+"/holds", map[string]any{"task_id": task, "reason": args[3]}, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not hold the item", err, status, data)
		return
	}
	fmt.Printf("Held task %d in %s: %s\n", task, args[0], args[3])
}

// queuesRelease: coral-board queues release <name> <item>.
func queuesRelease(args []string) {
	if len(args) != 2 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues release <name> <item>")
		exitFn(1)
		return
	}
	task, ok := taskNumber(args[1])
	if !ok {
		fmt.Fprintln(os.Stderr, "The item is a task number")
		exitFn(1)
		return
	}
	id, ok := deploysQueueID(args[0])
	if !ok {
		return
	}
	data, status, err := apiCallRawAt("/api", "DELETE", "/merges/queues/"+strconv.FormatInt(id, 10)+"/holds/"+strconv.FormatInt(task, 10), nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not release the item", err, status, data)
		return
	}
	fmt.Printf("Released task %d in %s\n", task, args[0])
}

// queuesAsk: coral-board queues ask <name> <stage> --batch N. One yes or no for the Operator in Needs you.
func queuesAsk(args []string) {
	if len(args) != 4 || args[2] != "--batch" {
		fmt.Fprintln(os.Stderr, "Usage: coral-board queues ask <name> <stage> --batch N")
		exitFn(1)
		return
	}
	batch, err := strconv.Atoi(args[3])
	if err != nil || batch < 1 {
		fmt.Fprintln(os.Stderr, "The batch is a number")
		exitFn(1)
		return
	}
	id, ok := deploysQueueID(args[0])
	if !ok {
		return
	}
	data, status, err := apiCallRawAt("/api", "POST", "/merges/queues/"+strconv.FormatInt(id, 10)+"/oks", map[string]any{"stage": args[1], "batch": batch}, 30*time.Second)
	if err != nil || status != http.StatusOK {
		mergesFail("Could not ask for the OK", err, status, data)
		return
	}
	fmt.Printf("Asked the Operator for the OK of batch %d at %s: one question in Needs you. Asking moves nothing.\n", batch, args[1])
}
