package board

import (
	"strconv"
	"strings"
)

// The two buttons Coral itself puts on the question of a Deploys stage's Operator OK (Queues slice 7, #24842). Like the check and automation buttons they are not in the agent grammar (ParseAskButton refuses both),
// and the click runs on the server against the batch's basis the question carries.
const (
	ActionApproveStageOK = "approve-stage-ok"
	ActionDenyStageOK    = "deny-stage-ok"
)

// IsStageOKAction says whether a stored button belongs to a stage's OK question.
func IsStageOKAction(action string) bool {
	return action == ActionApproveStageOK || action == ActionDenyStageOK
}

// StageOKArg is the argument both buttons carry: queue, batch, stage and the basis the Operator was shown.
func StageOKArg(queueID int64, batch int, stage, basis string) string {
	return strconv.FormatInt(queueID, 10) + ":" + strconv.Itoa(batch) + ":" + stage + ":" + basis
}

// SplitStageOKArg is the reverse of StageOKArg.
func SplitStageOKArg(arg string) (queueID int64, batch int, stage, basis string, ok bool) {
	p := strings.Split(arg, ":")
	if len(p) != 4 {
		return 0, 0, "", "", false
	}
	q, err1 := strconv.ParseInt(p[0], 10, 64)
	b, err2 := strconv.Atoi(p[1])
	if err1 != nil || err2 != nil || q < 1 || b < 1 || p[2] == "" || p[3] == "" {
		return 0, 0, "", "", false
	}
	return q, b, p[2], p[3], true
}
