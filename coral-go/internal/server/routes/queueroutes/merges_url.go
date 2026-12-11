package queueroutes

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/landedcommits"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// The url check of a Deploys stage (Queues slice 13, task #24843): Production read from the service itself. Coral reads an https address, at most every 5 minutes and for 10 s at most, and only once the
// Operator approved exactly that text. The answer is never shown: only the commit or version found in it, so an address cannot be used to read something else into the page.

const (
	urlReadEvery = 5 * time.Minute
	urlReadLimit = 10 * time.Second
	urlReadBytes = 64 << 10
)

// urlRead is one read of an address.
type urlRead struct {
	commit, version string
	err             error
	at              time.Time
}

type urlEntry struct {
	last     urlRead
	has      bool
	inflight chan struct{}
}

// urlProbe reads the addresses, one read at a time per address, the last answer kept for 5 minutes.
type urlProbe struct {
	client *http.Client
	now    func() time.Time
	mu     sync.Mutex
	cache  map[string]*urlEntry
}

// urlDial is how the probe reaches an address. The zero value is Coral's own: names resolved by the system, every inside address
// refused. Tests give their server's TLS roots, a lookup that sends a name where they want and, for a server on loopback, blocked.
type urlDial struct {
	tls     *tls.Config
	blocked func(net.IP) bool
	lookup  func(ctx context.Context, host string) ([]net.IPAddr, error)
}

// errURLInside is a connect refused because the address leads inside this computer or its network.
var errURLInside = errors.New("the address leads inside this computer or its network")

// newURLProbe reads through its own transport: no proxy from the environment, no cookies, and a redirect is never followed, so Coral calls only the
// address the Operator approved. Each connect is checked on the address it really dials, after DNS (Security's MUST, #24843): loopback,
// link-local (169.254.169.254, fe80::/10), private, unspecified and multicast addresses are refused, so a name that later resolves inside is refused too.
func newURLProbe(d urlDial) *urlProbe {
	blocked := d.blocked
	if blocked == nil {
		blocked = httputil.IsIPBlocked
	}
	lookup := d.lookup
	if lookup == nil {
		lookup = net.DefaultResolver.LookupIPAddr
	}
	dialer := &net.Dialer{Timeout: urlReadLimit, Control: func(_, address string, _ syscall.RawConn) error {
		host, _, err := net.SplitHostPort(address)
		if ip := net.ParseIP(host); err != nil || ip == nil || blocked(ip) {
			return errURLInside
		}
		return nil
	}}
	tr := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			var ips []net.IPAddr
			if ip := net.ParseIP(host); ip != nil {
				ips = []net.IPAddr{{IP: ip}}
			} else if ips, err = lookup(ctx, host); err != nil {
				return nil, err
			}
			err = errors.New("the address's name has no IP address")
			for _, ip := range ips {
				var c net.Conn
				if c, err = dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port)); err == nil {
					return c, nil
				}
			}
			return nil, err
		},
		TLSHandshakeTimeout:   urlReadLimit,
		ResponseHeaderTimeout: urlReadLimit,
		MaxIdleConns:          4,
		IdleConnTimeout:       time.Minute,
		ForceAttemptHTTP2:     true,
	}
	if d.tls != nil {
		tr.TLSClientConfig = d.tls.Clone()
	}
	c := &http.Client{Transport: tr, Timeout: urlReadLimit, Jar: nil,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return &urlProbe{client: c, now: time.Now, cache: map[string]*urlEntry{}}
}

// read is the address's answer: the last one when it is under 5 minutes old, else a new read. A caller out of time gets the last answer, if there is one.
func (p *urlProbe) read(ctx context.Context, u string) urlRead {
	p.mu.Lock()
	e := p.cache[u]
	if e == nil {
		e = &urlEntry{}
		p.cache[u] = e
	}
	if e.has && p.now().Sub(e.last.at) < urlReadEvery {
		r := e.last
		p.mu.Unlock()
		return r
	}
	if e.inflight == nil {
		ch := make(chan struct{})
		e.inflight = ch
		go func() {
			defer safego.Recover("merges url probe")
			done := false
			defer func() { // a read that panicked (safego recovers it) must not leave the address "still being read" for ever (#24983): free it, so the next ask reads again
				if !done {
					p.mu.Lock()
					e.inflight = nil
					p.mu.Unlock()
					close(ch)
				}
			}()
			r := p.fetch(u)
			p.mu.Lock()
			e.last, e.has, e.inflight = r, true, nil
			p.mu.Unlock()
			done = true
			close(ch)
		}()
	}
	ch := e.inflight
	p.mu.Unlock()
	select {
	case <-ch:
	case <-ctx.Done():
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if e.has {
		return e.last
	}
	return urlRead{err: errors.New("the address is still being read; look again in a moment")}
}

func (p *urlProbe) fetch(u string) urlRead {
	r := urlRead{at: p.now()}
	pu, err := url.Parse(u)
	if err != nil || pu.Scheme != "https" || pu.Hostname() == "" || pu.User != nil {
		r.err = errors.New("the address is not an https address")
		return r
	}
	ctx, cancel := context.WithTimeout(context.Background(), urlReadLimit)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		r.err = errors.New("the address is not an https address")
		return r
	}
	req.Header.Set("User-Agent", "Coral (deploy stage check)")
	req.Header.Set("Accept", "application/json, text/plain")
	resp, err := p.client.Do(req)
	if err != nil {
		if errors.Is(err, errURLInside) {
			r.err = errors.New("the address leads inside this computer or its network; Coral calls only public addresses")
		} else if ctx.Err() != nil {
			r.err = errors.New("the address did not answer within 10 s")
		} else {
			r.err = errors.New("the address could not be reached")
		}
		return r
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode >= 300 && resp.StatusCode < 400:
		r.err = fmt.Errorf("the address answered with a redirect (HTTP %d); Coral reads only the exact address that was approved", resp.StatusCode)
		return r
	case resp.StatusCode < 200 || resp.StatusCode >= 300:
		r.err = fmt.Errorf("the address answered HTTP %d", resp.StatusCode)
		return r
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, urlReadBytes))
	if err != nil && len(body) == 0 {
		r.err = errors.New("the address's answer could not be read")
		return r
	}
	r.commit, r.version = urlAnswer(body)
	return r
}

var (
	urlCommitRe  = regexp.MustCompile(`^[0-9a-fA-F]{7,40}$`)
	urlVersionRe = regexp.MustCompile(`^v?[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$`)
	urlLetterRe  = regexp.MustCompile(`[a-fA-F]`)
	urlCommitKey = []string{"commit", "sha", "git_sha", "git_commit", "commit_sha", "revision", "rev"}
	urlVerKey    = []string{"version", "tag", "release", "app_version"}
)

// urlAnswer finds the commit and the version an answer names: the answer itself (its first word), or, for JSON, the value of a commit, sha or revision field and of a version, tag or release field, at any depth.
func urlAnswer(body []byte) (commit, version string) {
	s := strings.TrimSpace(string(body))
	if strings.HasPrefix(s, "{") {
		var v any
		if json.Unmarshal([]byte(s), &v) != nil {
			return "", ""
		}
		commit, version = jsonAnswer(v, 0)
		return commit, version
	}
	f := strings.Fields(s)
	if len(f) == 0 {
		return "", ""
	}
	w := f[0]
	if urlCommitRe.MatchString(w) && (len(w) == 40 || urlLetterRe.MatchString(w)) { // a word of digits only is a date or a number far more often than a commit
		return strings.ToLower(w), ""
	}
	if urlVersionRe.MatchString(w) {
		return "", w
	}
	return "", ""
}

func jsonAnswer(v any, depth int) (commit, version string) {
	m, ok := v.(map[string]any)
	if !ok || depth > 4 {
		return "", ""
	}
	val := func(names []string, re *regexp.Regexp) string {
		for _, n := range names {
			for k, x := range m {
				if s, ok := x.(string); ok && strings.EqualFold(k, n) && re.MatchString(strings.TrimSpace(s)) {
					return strings.TrimSpace(s)
				}
			}
		}
		return ""
	}
	commit, version = strings.ToLower(val(urlCommitKey, urlCommitRe)), val(urlVerKey, urlVersionRe)
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if commit != "" && version != "" {
			break
		}
		c, ver := jsonAnswer(m[k], depth+1)
		if commit == "" {
			commit = c
		}
		if version == "" {
			version = ver
		}
	}
	return commit, version
}

// mergesURLCheck is where a url stage's address stands, as the view shows it: approved or not, and what the service said it runs.
type mergesURLCheck struct {
	Stage  string `json:"stage"`
	URL    string `json:"url"`
	Holds  string `json:"holds"`
	State  string `json:"state"`             // approved, pending or denied: the Operator's answer about this exact address
	Value  string `json:"value,omitempty"`   // the commit (10 characters) or the version the service named
	Error  string `json:"error,omitempty"`   // why the stage cannot be read
	ReadAt string `json:"read_at,omitempty"` // when the address was last read
	ref    string // the git ref of what the service runs
}

// urlChecks reads the address of every url stage once for the whole page.
func (h *MergesHandler) urlChecks(ctx context.Context, q *board.MergeQueue, stages []board.MergeStage, repo mergesRepo, root string) []*mergesURLCheck {
	var out []*mergesURLCheck
	for _, st := range stages {
		if st.Reached == nil || st.Reached.URL == "" {
			continue
		}
		c := &mergesURLCheck{Stage: st.Key, URL: st.Reached.URL, Holds: st.Reached.Holds, State: q.URLState(st.Reached.URL)}
		out = append(out, c)
		switch c.State {
		case board.URLPending:
			c.Error = "the address waits for the Operator's approval in Needs you"
			continue
		case board.URLDenied:
			c.Error = "the Operator denied this address: change it to ask again"
			continue
		}
		if !repo.Available { // every row is unknown already: the address is not called for nothing
			continue
		}
		r := h.urls.read(ctx, c.URL)
		if !r.at.IsZero() {
			c.ReadAt = r.at.UTC().Format(time.RFC3339)
		}
		if r.err != nil {
			c.Error = "the address could not be read: " + r.err.Error()
			continue
		}
		if c.Holds == board.URLHoldsVersion {
			if r.version == "" {
				c.Error = "the address's answer names no version"
				continue
			}
			c.Value = r.version
			for _, name := range []string{r.version, "v" + strings.TrimPrefix(r.version, "v"), strings.TrimPrefix(r.version, "v")} {
				if gitutil.Command(ctx, root, "rev-parse", "--verify", "--quiet", "refs/tags/"+name+"^{commit}").Run() == nil {
					c.ref = "refs/tags/" + name
					break
				}
			}
			if c.ref == "" {
				c.Error = "the service runs version " + r.version + ", and no tag of this repository is named so"
			}
			continue
		}
		if r.commit == "" {
			c.Error = "the address's answer names no commit"
			continue
		}
		c.Value = r.commit[:min(10, len(r.commit))]
		if gitutil.Command(ctx, root, "cat-file", "-e", r.commit+"^{commit}").Run() != nil {
			c.Error = "the service runs commit " + c.Value + ", which is not in this repository (fetch it first)"
			continue
		}
		c.ref = r.commit
	}
	return out
}

// urlReached is the url stage's answer for a row: reached when the row's change is at or before what the service runs.
func (h *MergesHandler) urlReached(ctx context.Context, c *mergesURLCheck, root string, row *mergesRow) (state, value, why string) {
	if c == nil {
		return landedcommits.Unknown, "", "the address was not read"
	}
	if c.ref == "" {
		return landedcommits.Unknown, "", c.Error
	}
	state, _, err := h.git.LandedAs(ctx, root, c.ref, row.ApprovedHead)
	if err != nil {
		return state, "", err.Error()
	}
	return state, c.Value, ""
}

// AskURLApprovals files one question in Needs you, on the board, for each address of the queue that waits for the Operator, and closes the questions about addresses no stage reads any more.
func (h *MergesHandler) AskURLApprovals(ctx context.Context, project string, q *board.MergeQueue) {
	open, err := h.bs.OpenQueueURLAskHashes(ctx, project, q.ID)
	if err != nil {
		return
	}
	pending := map[string]string{}
	for _, u := range q.PendingURLs() {
		pending[board.URLHash(u)] = u
	}
	asked := map[string]bool{}
	for id, hash := range open {
		if _, ok := pending[hash]; !ok {
			_ = h.bs.CloseAsk(ctx, project, id, "Coral", "the address changed or was answered: this question is out of date")
			continue
		}
		asked[hash] = true
	}
	var names []string
	if subs, err := h.bs.ListSubscribers(ctx, project); err == nil {
		for _, s := range subs {
			names = append(names, s.SubscriberID)
		}
	}
	for _, u := range q.PendingURLs() {
		if asked[board.URLHash(u)] {
			continue
		}
		stage, holds := "", ""
		for _, st := range q.Definition.StageList {
			if st.Reached != nil && st.Reached.URL == u {
				stage, holds = st.Word, st.Reached.Holds
				if stage == "" {
					stage = st.Key
				}
				break
			}
		}
		content := "@Operator [Coral] The merge queue " + board.DefuseMentions(strconv.Quote(q.Name), names) + " (#" + strconv.FormatInt(q.ID, 10) + ") waits for your approval of the address its stage " +
			board.DefuseMentions(strconv.Quote(stage), names) + " reads:\n" + board.DefuseMentions(u, names) +
			"\nCoral will call it at most every 5 minutes and read the " + holds + " it names, nothing else. Approve it only if you recognise this exact address. Deny: Coral never calls it."
		msg, err := h.bs.PostSystemDefusedMessage(ctx, project, "Coral", content, nil)
		if err != nil {
			slog.Warn("address approval question not posted", "board", project, "queue", q.ID, "error", err)
			continue
		}
		if err := h.bs.RecordAsk(ctx, project, msg, []string{board.OperatorName}); err != nil {
			slog.Warn("address approval question not recorded", "board", project, "queue", q.ID, "error", err)
			continue
		}
		arg := board.QueueURLButtonArg(q.ID, u)
		buttons := []board.AskButton{{Label: "Approve", Action: board.ActionApproveQueueURL, Arg: arg}, {Label: "Deny", Action: board.ActionDenyQueueURL, Arg: arg}}
		if err := h.bs.RecordAskButtons(ctx, project, msg.ID, buttons, time.Now()); err != nil {
			slog.Warn("address approval buttons not stored", "board", project, "queue", q.ID, "error", err)
		}
	}
}

// approveOwnURLs records the Operator's approval of the addresses the Operator wrote in this request: the person wrote the exact text, so no question is asked.
func (h *MergesHandler) approveOwnURLs(ctx context.Context, q *board.MergeQueue, written *[]board.MergeStage) *board.MergeQueue {
	if written == nil {
		return q
	}
	mine := map[string]bool{}
	for _, st := range *written {
		if st.Reached != nil {
			mine[strings.TrimSpace(st.Reached.URL)] = true
		}
	}
	for _, u := range q.PendingURLs() {
		if !mine[u] {
			continue
		}
		if out, err := h.bs.DecideMergeQueueURL(ctx, q.ID, u, board.URLApproved, "Operator"); err == nil && out != nil {
			q = out
		}
	}
	return q
}

// RunQueueURLButton is the board's Approve or Deny of a url stage's address (runQueueURLButton): bs is the board's store.
func RunQueueURLButton(bs *board.Store, w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	buttonBoard{bs: bs}.runQueueURLButton(w, r, project, askID, b, out)
}

// runQueueURLButton runs a claimed Approve or Deny of an address. It answers the request itself.
func (h buttonBoard) runQueueURLButton(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	ctx := r.Context()
	stale := func(code, why string) {
		_ = h.bs.CloseAsk(ctx, project, askID, "Coral", why)
		routekit.WriteError(w, http.StatusConflict, code, why)
	}
	id, hash, ok := board.SplitQueueURLButtonArg(b.Arg)
	if !ok {
		stale("address_gone", "this question names no address")
		return
	}
	q, err := h.bs.GetMergeQueue(ctx, id)
	if err != nil {
		_, _ = h.bs.ReleaseAskButton(ctx, project, askID, b.ID)
		routekit.ErrInternalServer(w, "could not read the merge queue")
		return
	}
	if q == nil {
		stale("address_gone", "the merge queue is gone")
		return
	}
	u := q.URLWithHash(hash)
	if u == "" {
		stale("address_changed", "the address changed since this question was filed: look at the new question")
		return
	}
	state := board.URLDenied
	if b.Action == board.ActionApproveQueueURL {
		state = board.URLApproved
	}
	if _, err := h.bs.DecideMergeQueueURL(ctx, id, u, state, board.OperatorName); err != nil {
		_, _ = h.bs.ReleaseAskButton(ctx, project, askID, b.ID)
		routekit.ErrInternalServer(w, "could not record the answer")
		return
	}
	out["result"] = state
	out["ran"] = true
	_ = h.bs.CloseAsk(ctx, project, askID, "Operator", state+" the address of merge queue #"+strconv.FormatInt(id, 10))
	routekit.WriteJSON(w, http.StatusOK, out)
}
