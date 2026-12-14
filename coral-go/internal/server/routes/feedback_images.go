package routes

import (
	"encoding/binary"
)

// Images attached to feedback (#620 revision 2): screenshots a person adds to a report. They are untrusted bytes from the browser and go on to
// Coral Hub, which stores them, so each one is checked here from its own bytes (never its file name or the browser's type) and its metadata is
// removed before it leaves this computer:
//   - PNG, JPEG, GIF or WebP by the magic bytes; anything else (SVG, HTML, a PDF named .png) is refused.
//   - A PNG, GIF or WebP must end where its picture ends (IEND, the trailer, the RIFF size): one with something appended (a ZIP or a page after
//     the picture, a polyglot) is refused. A JPEG is cut at the end of its picture instead (stripJPEG keeps nothing after the EOI): phones
//     write a second picture there, so refusing it would refuse ordinary phone photos, and what was appended never reaches the Hub.
//   - Its size in pixels is read from the header only, so nothing ever decodes a bomb, and held to Coral Hub's limits (feedbackPixelsOK: at
//     most 10,000 on a side and 20 megapixels), which are tighter than auto-attach's, so the dialog says "too large in pixels" rather than
//     sending a picture the Hub would refuse with a 400 (#624).
//   - Metadata is stripped without decoding or re-encoding (the auto-attach strippers): EXIF and GPS, XMP, IPTC, comments, text chunks,
//     JPEG thumbnails; for WebP the EXIF and XMP chunks are dropped and the VP8X flags say so, and an animation frame keeps only its picture.
//   - Colour profiles are dropped too (JPEG APP2 ICC, PNG iCCP, WebP ICCP): a profile can name the device and carry free text, and a
//     slight colour shift in a bug report's screenshot does not matter (#620 security review).

const (
	feedbackMaxImages     = 3
	feedbackMaxImageBytes = 5 << 20 // each, as the person attached it
	feedbackWebPMaxChunks = 1 << 16
	feedbackMaxImageSide  = 10000      // Coral Hub refuses an image above 10,000 on a side (#624)
	feedbackMaxImagePix   = 20_000_000 // and above 20 megapixels
)

// feedbackPixelsOK reports whether a w x h picture is within Coral Hub's limits for a feedback image.
func feedbackPixelsOK(w, h int) bool {
	return w > 0 && h > 0 && w <= feedbackMaxImageSide && h <= feedbackMaxImageSide && int64(w)*int64(h) <= feedbackMaxImagePix
}

// feedbackImageTypes are the types an attached image may be, with the extension of the name Coral gives it for the Hub.
var feedbackImageTypes = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}

type feedbackImage struct {
	mediaType string
	ext       string
	data      []byte
}

// The words the dialog shows for an image that is refused.
const (
	feedbackImageWrongType = "Only PNG, JPEG, GIF and WebP images can be attached"
	feedbackImageUnread    = "An image could not be read as a picture; save it again as PNG or JPEG and attach that"
	feedbackImageAppended  = "An image has other data after the picture; save it again as PNG or JPEG and attach that"
	feedbackImageTooBig    = "An image is too large in pixels; attach a smaller screenshot"
)

// cleanFeedbackImage returns the image as it is sent (its metadata removed), or the words for why it is refused.
func cleanFeedbackImage(data []byte) (feedbackImage, string) {
	mediaType := sniffImageFamily(data)
	ext, ok := feedbackImageTypes[mediaType]
	if !ok {
		return feedbackImage{}, feedbackImageWrongType
	}
	if !feedbackImageEndsWithThePicture(data, mediaType) {
		return feedbackImage{}, feedbackImageAppended
	}
	var out []byte
	var err error
	switch mediaType {
	case "image/webp":
		out, err = stripWebPMetadata(data)
	case "image/jpeg":
		if out, err = stripImageMetadata(data, mediaType); err == nil {
			out, err = dropJPEGColourProfile(out)
		}
	case "image/png":
		if out, err = stripImageMetadata(data, mediaType); err == nil {
			out, err = dropPNGColourProfile(out)
		}
	default:
		out, err = stripImageMetadata(data, mediaType)
	}
	if err != nil || sniffImageFamily(out) != mediaType {
		return feedbackImage{}, feedbackImageUnread
	}
	w, h, ok := imageDimensions(out, mediaType)
	if !ok {
		return feedbackImage{}, feedbackImageUnread
	}
	if !feedbackPixelsOK(w, h) {
		return feedbackImage{}, feedbackImageTooBig
	}
	return feedbackImage{mediaType: mediaType, ext: ext, data: out}, ""
}

// feedbackImageEndsWithThePicture reports whether a PNG, GIF or WebP file's last bytes are the end of its picture, so nothing was appended after it.
func feedbackImageEndsWithThePicture(d []byte, mediaType string) bool {
	switch mediaType {
	case "image/png":
		end, ok := pngPictureEnd(d)
		return ok && end == len(d)
	case "image/jpeg":
		return true // cut at the EOI by stripJPEG, not refused (see the top of this file)
	case "image/gif":
		end, ok := gifPictureEnd(d)
		return ok && end == len(d)
	case "image/webp":
		return len(d) >= 20 && int64(binary.LittleEndian.Uint32(d[4:8]))+8 == int64(len(d))
	}
	return false
}

// pngPictureEnd walks a PNG's chunks (length, type, data, CRC) to the end of its IEND chunk. Nothing is decompressed.
func pngPictureEnd(d []byte) (int, bool) {
	off := 8
	for n := 0; n < stripMaxElements && off+12 <= len(d); n++ {
		size := int(binary.BigEndian.Uint32(d[off : off+4]))
		if size < 0 || size > len(d)-off-12 {
			return 0, false
		}
		typ := string(d[off+4 : off+8])
		off += 12 + size
		if typ == "IEND" {
			return off, true
		}
	}
	return 0, false
}

// gifPictureEnd walks a GIF's blocks (the colour tables, extensions and images with their data sub-blocks) to just after its trailer. Nothing
// is decompressed.
func gifPictureEnd(d []byte) (int, bool) {
	if len(d) < 13 {
		return 0, false
	}
	off := 13
	if d[10]&0x80 != 0 { // a global colour table
		off += 3 << (int(d[10]&0x07) + 1)
	}
	subBlocks := func() bool { // data sub-blocks, to the zero-length one that ends them
		for n := 0; n < stripMaxElements; n++ {
			if off >= len(d) {
				return false
			}
			size := int(d[off])
			off += 1 + size
			if size == 0 {
				return off <= len(d)
			}
		}
		return false
	}
	for n := 0; n < stripMaxElements; n++ {
		if off >= len(d) {
			return 0, false
		}
		switch d[off] {
		case 0x3B: // the trailer
			return off + 1, true
		case 0x21: // an extension: its label, then sub-blocks
			off += 2
			if !subBlocks() {
				return 0, false
			}
		case 0x2C: // an image: its descriptor, a local colour table, the LZW code size, then sub-blocks
			if off+10 > len(d) {
				return 0, false
			}
			flags := d[off+9]
			off += 10
			if flags&0x80 != 0 {
				off += 3 << (int(flags&0x07) + 1)
			}
			off++ // the LZW minimum code size
			if !subBlocks() {
				return 0, false
			}
		default:
			return 0, false
		}
	}
	return 0, false
}

// webpKeptChunks are the WebP chunks that are the picture: the bitstream (lossy or lossless), the extended header, alpha, animation and its
// frames. EXIF, XMP, the colour profile (ICCP) and any unknown chunk are dropped. An animation frame (ANMF) is rebuilt by webpFrame.
var webpKeptChunks = map[string]bool{"VP8 ": true, "VP8L": true, "VP8X": true, "ALPH": true, "ANIM": true, "ANMF": true}

// webpFrameKeptChunks are the subchunks an animation frame keeps after its 16-byte header: its alpha and its bitstream. Anything else in a
// frame (EXIF, XMP, an unknown chunk) is dropped; real encoders write nothing else there.
var webpFrameKeptChunks = map[string]bool{"ALPH": true, "VP8 ": true, "VP8L": true}

// webpFrame rebuilds an ANMF chunk's payload with its 16-byte header and only webpFrameKeptChunks, or fails when a subchunk runs past the
// frame or the frame holds no bitstream.
func webpFrame(p []byte) ([]byte, error) {
	if len(p) < 16 {
		return nil, errAttach("bad_image")
	}
	out := append(make([]byte, 0, len(p)), p[:16]...)
	picture := false
	for off, n := int64(16), 0; off < int64(len(p)); n++ {
		if n >= feedbackWebPMaxChunks || off+8 > int64(len(p)) {
			return nil, errAttach("bad_image")
		}
		id := string(p[off : off+4])
		size := int64(binary.LittleEndian.Uint32(p[off+4 : off+8]))
		if off+8+size > int64(len(p)) {
			return nil, errAttach("bad_image")
		}
		next := min(off+8+size+size&1, int64(len(p)))
		if webpFrameKeptChunks[id] {
			out = append(out, p[off:next]...)
			if size&1 == 1 && next == int64(len(p)) { // the pad byte is missing: add it
				out = append(out, 0)
			}
			picture = picture || id != "ALPH"
		}
		off = next
	}
	if !picture {
		return nil, errAttach("bad_image")
	}
	return out, nil
}

// stripWebPMetadata rewrites a WebP with only webpKeptChunks, the VP8X flags for EXIF and XMP cleared, and the RIFF size set to match. It walks
// the chunk list once and decodes nothing; a chunk that runs past the end, a first chunk that is not a picture's, or a file with no picture is
// refused.
func stripWebPMetadata(d []byte) ([]byte, error) {
	if len(d) < 20 || string(d[0:4]) != "RIFF" || string(d[8:12]) != "WEBP" {
		return nil, errAttach("bad_image")
	}
	end := int64(binary.LittleEndian.Uint32(d[4:8])) + 8
	if end > int64(len(d)) {
		return nil, errAttach("bad_image")
	}
	out := make([]byte, 12, len(d))
	copy(out, d[:12])
	picture := false
	for off, n := int64(12), 0; off < end; n++ {
		if n >= feedbackWebPMaxChunks || off+8 > end {
			return nil, errAttach("bad_image")
		}
		id := string(d[off : off+4])
		size := int64(binary.LittleEndian.Uint32(d[off+4 : off+8]))
		next := off + 8 + size + size&1
		if off+8+size > end {
			return nil, errAttach("bad_image")
		}
		if n == 0 && id != "VP8 " && id != "VP8L" && id != "VP8X" {
			return nil, errAttach("bad_image")
		}
		if id == "ANMF" {
			frame, err := webpFrame(d[off+8 : off+8+size])
			if err != nil {
				return nil, err
			}
			out = append(append(append(out, "ANMF"...), binary.LittleEndian.AppendUint32(nil, uint32(len(frame)))...), frame...)
			if len(frame)%2 == 1 {
				out = append(out, 0)
			}
			picture = true
		} else if webpKeptChunks[id] {
			start := len(out)
			out = append(out, d[off:min(next, end)]...)
			if next > end { // the last chunk's pad byte is missing: add it
				out = append(out, 0)
			}
			if id == "VP8X" && size >= 1 {
				out[start+8] &^= 0x20 | 0x08 | 0x04 // the ICC, EXIF and XMP flags: those chunks are gone
			}
			if id == "VP8 " || id == "VP8L" {
				picture = true
			}
		}
		off = next
	}
	if !picture {
		return nil, errAttach("bad_image")
	}
	binary.LittleEndian.PutUint32(out[4:8], uint32(len(out)-8))
	return out, nil
}

// dropJPEGColourProfile removes the APP2 ICC_PROFILE segments from a JPEG that stripJPEG has already rebuilt (SOI, kept segments, scans,
// EOI). It walks the segments and the scan data as stripJPEG does and decodes nothing.
func dropJPEGColourProfile(d []byte) ([]byte, error) {
	if len(d) < 4 || d[0] != 0xFF || d[1] != 0xD8 {
		return nil, errAttach("bad_image")
	}
	out := append(make([]byte, 0, len(d)), 0xFF, 0xD8)
	for i, elements := 2, 0; i+2 <= len(d); elements++ {
		if elements > stripMaxElements || d[i] != 0xFF {
			return nil, errAttach("bad_image")
		}
		marker := d[i+1]
		if marker == 0xD9 {
			return append(out, 0xFF, 0xD9), nil
		}
		if i+4 > len(d) {
			return nil, errAttach("bad_image")
		}
		n := int(binary.BigEndian.Uint16(d[i+2 : i+4]))
		if n < 2 || i+2+n > len(d) {
			return nil, errAttach("bad_image")
		}
		if !(marker == 0xE2 && string(d[i+4:min(i+16, i+2+n)]) == "ICC_PROFILE\x00") {
			out = append(out, d[i:i+2+n]...)
		}
		i += 2 + n
		if marker != 0xDA {
			continue
		}
		start := i // the scan data, to the next marker that is not a stuffed 0x00 or a restart marker
		for i+1 < len(d) && !(d[i] == 0xFF && d[i+1] != 0x00 && !(d[i+1] >= 0xD0 && d[i+1] <= 0xD7)) {
			i++
		}
		out = append(out, d[start:i]...)
	}
	return nil, errAttach("bad_image")
}

// dropPNGColourProfile removes the iCCP chunk from a PNG that stripPNGText has already rebuilt (it ends at IEND).
func dropPNGColourProfile(d []byte) ([]byte, error) {
	out := append(make([]byte, 0, len(d)), d[:min(8, len(d))]...)
	for i, elements := 8, 0; i < len(d); elements++ {
		if i+12 > len(d) || elements > stripMaxElements {
			return nil, errAttach("bad_image")
		}
		n := int64(binary.BigEndian.Uint32(d[i : i+4]))
		if int64(i)+12+n > int64(len(d)) {
			return nil, errAttach("bad_image")
		}
		end := i + 12 + int(n)
		if string(d[i+4:i+8]) != "iCCP" {
			out = append(out, d[i:end]...)
		}
		i = end
	}
	return out, nil
}
