package historyroutes

// SetIndexReady sets the question History asks before it says there are no chats: has the first index pass finished (#10291).
func (h *HistoryHandler) SetIndexReady(f func() bool) { h.indexReady = f }

// SetIndexKick sets what an empty History asks of the indexer (#6198).
func (h *HistoryHandler) SetIndexKick(f func()) { h.indexKick = f }
