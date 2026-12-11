// Package queueroutes serves Coral's queues (the queues spec): the resource queue (#13613), the merge queue (Deploys, #24502), the spend queues (task #24844) and the one read over
// them all (/api/queues, #24836). It was cut out of routes (task #25656, slice 3); routes keeps the names the server, the board and the sessions use as aliases and forwards
// (queueroutes_forward.go), and the board's own merge-queue routes and buttons (merge_queue.go, merge_board_buttons.go).
package queueroutes
