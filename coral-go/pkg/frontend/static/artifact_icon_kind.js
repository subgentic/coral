/* Artifact icon color follows file type, never its review state (Operator, #24169).
 * The ir-tone palette is shared with Inbox; text documents have one blue throughout. */
import { loadStyles } from './lazy_styles.js';
if (typeof document !== 'undefined') await loadStyles('inbox_row.css'); // the ir-tone palette, wherever a file icon is drawn (task #24228); a node test has no document
const TONE_BY_EXT = {
    txt: 'blue', text: 'blue', md: 'blue', markdown: 'blue', log: 'blue', rtf: 'blue', doc: 'blue', docx: 'blue', odt: 'blue', pdf: 'blue',
    html: 'blue', htm: 'blue', css: 'blue', js: 'blue', mjs: 'blue', ts: 'blue', tsx: 'blue', jsx: 'blue', py: 'blue', go: 'blue', rs: 'blue', sh: 'blue', json: 'blue', yaml: 'blue', yml: 'blue', xml: 'blue',
    png: 'purple', jpg: 'purple', jpeg: 'purple', gif: 'purple', webp: 'purple', svg: 'purple', avif: 'purple', ico: 'purple', bmp: 'purple', tiff: 'purple', tif: 'purple', heic: 'purple',
    csv: 'amber', tsv: 'amber', xls: 'amber', xlsx: 'amber', ods: 'amber',
    mp4: 'red', mov: 'red', webm: 'red', avi: 'red', mkv: 'red',
    mp3: 'green', wav: 'green', ogg: 'green', flac: 'green', m4a: 'green', aac: 'green',
};
export function artifactTypeTone(item = {}) {
    const ext = /\.([a-z0-9]+)$/i.exec(String(item.name || item.filename || ''))?.[1]?.toLowerCase();
    if (TONE_BY_EXT[ext]) return TONE_BY_EXT[ext];
    const type = String(item.media_type || item.content_type || '').split(';')[0].trim().toLowerCase();
    if (type.startsWith('image/')) return 'purple';
    if (/csv|tab-separated|spreadsheet|excel/.test(type)) return 'amber';
    if (type.startsWith('video/')) return 'red';
    if (type.startsWith('audio/')) return 'green';
    if (type.startsWith('text/') || /pdf|word|document|json|javascript|xml|yaml/.test(type)) return 'blue';
    return 'neutral';
}
