// The armed adoption of the owner label (#6108): pressing Confirm owner on this computer arms it for a minute, and the first owner-only request the Hub stamps for
// the owner alone in that minute records the label (routes' hub_owner_label.go holds the routes that arm it).

package routekit

import (
	"context"
	"sync"
	"time"
)

const (
	OwnerArmWindow = time.Minute // how long a press of Confirm owner is good for
	OwnerArmsMax   = 3           // presses per hour, counted per run of Coral (in memory: a restart starts again, which needs someone at this computer too)
	OwnerArmsSpan  = time.Hour
)

// OwnerArm is the armed adoption: in memory only (a restart disarms it), one-shot, and the presses of the last hour for the rate limit.
var OwnerArm = struct {
	sync.Mutex
	Until time.Time
	Link  string // "" for the enrollment's own link; else the added link the arm is for (#20407)
	Arms  []time.Time
}{}

// OwnerNow is the clock (a test replaces it).
var OwnerNow = time.Now

// HubOwnerAdopt records a label for the enrolment when adoption is allowed (the connected hub is the enrolled one); set by SetOwnerLabelStore.
var HubOwnerAdopt func(ctx context.Context, user string) bool

// ArmOwnerAdoption arms the adoption for OwnerArmWindow, unless it was pressed OwnerArmsMax times in the last hour (then ok is false and retry says how long to wait).
func ArmOwnerAdoption(now time.Time, link string) (until time.Time, ok bool, retry time.Duration) {
	OwnerArm.Lock()
	defer OwnerArm.Unlock()
	kept := OwnerArm.Arms[:0]
	for _, t := range OwnerArm.Arms {
		if now.Sub(t) < OwnerArmsSpan {
			kept = append(kept, t)
		}
	}
	OwnerArm.Arms = kept
	if len(kept) >= OwnerArmsMax {
		return time.Time{}, false, OwnerArmsSpan - now.Sub(kept[0])
	}
	OwnerArm.Arms = append(OwnerArm.Arms, now)
	OwnerArm.Until = now.Add(OwnerArmWindow)
	OwnerArm.Link = link
	return OwnerArm.Until, true, 0
}

// TakeOwnerArm reports whether the adoption is armed for link and not expired, and disarms it: one request through that link gets the chance, whatever it turns out to be. An arm for another link is neither
// used nor used up by this one (#20407): a request through Hub A cannot spend the minute the Operator gave Hub B.
func TakeOwnerArm(now time.Time, link string) bool {
	OwnerArm.Lock()
	defer OwnerArm.Unlock()
	if !OwnerArm.Until.IsZero() && now.Before(OwnerArm.Until) && OwnerArm.Link != link {
		return false
	}
	armed := !OwnerArm.Until.IsZero() && now.Before(OwnerArm.Until)
	OwnerArm.Until, OwnerArm.Link = time.Time{}, ""
	return armed
}

func OwnerArmedUntil(now time.Time) time.Time {
	OwnerArm.Lock()
	defer OwnerArm.Unlock()
	if !OwnerArm.Until.IsZero() && now.Before(OwnerArm.Until) {
		return OwnerArm.Until
	}
	return time.Time{}
}

// ForgetOwnerStamps forgets which accounts the Hub stamped as the owner and disarms the adoption: routes' SetOwnerLabelStore calls it, so a freshly wired handler
// starts with no memory of what was seen before it was wired (#6186). The statements are the ones that handler ran on these two variables before they moved here.
func ForgetOwnerStamps() {
	OwnerStamps.Lock()
	OwnerStamps.Seen = map[string]time.Time{}
	OwnerStamps.Unlock()
	OwnerArm.Lock()
	OwnerArm.Until, OwnerArm.Link, OwnerArm.Arms = time.Time{}, "", nil
	OwnerArm.Unlock()
}
