// Package lrucache is a small least-recently-used map whose size follows the number of agents (task #29009, the 1,000-agent plan's N5). The fixed caches it replaces held 256 to 4,096 entries and
// emptied completely when full: past that many agents every entry was rebuilt at once, again and again (1.1 GB allocated per rebuild at 5,000 agents, against 24 MB at 1,000). A Cache never
// empties: when it is full the entry used longest ago goes, one for each one added, and SizeFor makes room for the agents there are.
//
// A Cache is not safe for concurrent use: its owner holds its own lock, as it did around the map before.
package lrucache

import "container/list"

// Max is the most entries any Cache holds, however many agents it is sized for: a bound on memory when a count is wrong.
const Max = 1 << 18

// Cache maps K to V and forgets the entry used longest ago when it is full. The zero value is ready and holds DefaultFloor entries; Configure sets its sizes.
type Cache[K comparable, V any] struct {
	floor, perAgent, limit int
	m                      map[K]*list.Element
	l                      *list.List // front: used last
}

// DefaultFloor is the size of a Cache that was never configured.
const DefaultFloor = 512

type entry[K comparable, V any] struct {
	k K
	v V
}

// Configure sets the smallest size (floor: what the cache holds for a few agents) and how many entries one agent needs (perAgent). It changes nothing when called again with the same values, so an
// owner may call it at each use.
func (c *Cache[K, V]) Configure(floor, perAgent int) {
	if floor < 1 {
		floor = 1
	}
	if perAgent < 1 {
		perAgent = 1
	}
	if c.floor == floor && c.perAgent == perAgent {
		return
	}
	grown := c.limit > c.floor // sized for agents already: keep that room
	c.floor, c.perAgent = floor, perAgent
	if !grown || c.limit < floor {
		c.limit = floor
	}
	c.trim()
}

func (c *Cache[K, V]) init() {
	if c.m == nil {
		c.m, c.l = map[K]*list.Element{}, list.New()
	}
	if c.limit == 0 {
		if c.floor == 0 {
			c.floor, c.perAgent = DefaultFloor, 1
		}
		c.limit = c.floor
	}
}

// SizeFor makes the cache hold what that many agents need: perAgent entries each, never fewer than the floor nor more than Max. Fewer agents shrink it, the entries used longest ago going first.
func (c *Cache[K, V]) SizeFor(agents int) {
	c.init()
	n := c.floor
	if agents > 0 {
		if agents > Max/c.perAgent {
			n = Max
		} else if want := agents * c.perAgent; want > n {
			n = want
		}
	}
	if n > Max {
		n = Max
	}
	c.limit = n
	c.trim()
}

// Cap is how many entries the cache holds now.
func (c *Cache[K, V]) Cap() int { c.init(); return c.limit }

// Len is how many entries it has.
func (c *Cache[K, V]) Len() int { return len(c.m) }

// Get is the value kept for k, which counts as a use of it.
func (c *Cache[K, V]) Get(k K) (V, bool) {
	if e, ok := c.m[k]; ok {
		c.l.MoveToFront(e)
		return e.Value.(*entry[K, V]).v, true
	}
	var zero V
	return zero, false
}

// Peek is Get without counting as a use.
func (c *Cache[K, V]) Peek(k K) (V, bool) {
	if e, ok := c.m[k]; ok {
		return e.Value.(*entry[K, V]).v, true
	}
	var zero V
	return zero, false
}

// Put keeps v for k as the entry used last. When the cache is full the entry used longest ago goes, and only that one.
func (c *Cache[K, V]) Put(k K, v V) {
	c.init()
	if e, ok := c.m[k]; ok {
		e.Value.(*entry[K, V]).v = v
		c.l.MoveToFront(e)
		return
	}
	c.m[k] = c.l.PushFront(&entry[K, V]{k, v})
	c.trim()
}

// Delete forgets k.
func (c *Cache[K, V]) Delete(k K) {
	if e, ok := c.m[k]; ok {
		c.l.Remove(e)
		delete(c.m, k)
	}
}

// DropOldestWhile forgets entries from the one used longest ago for as long as drop says so, and stops at the first it keeps: the sweep of a cache whose entries age in the order they were used.
func (c *Cache[K, V]) DropOldestWhile(drop func(K, V) bool) {
	for c.l != nil {
		e := c.l.Back()
		if e == nil {
			return
		}
		en := e.Value.(*entry[K, V])
		if !drop(en.k, en.v) {
			return
		}
		c.l.Remove(e)
		delete(c.m, en.k)
	}
}

func (c *Cache[K, V]) trim() {
	for c.l != nil && len(c.m) > c.limit {
		e := c.l.Back()
		c.l.Remove(e)
		delete(c.m, e.Value.(*entry[K, V]).k)
	}
}
