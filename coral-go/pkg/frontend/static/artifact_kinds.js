/* What a file is, in words, from its name and media type (task #23280 for the preview card, #23301 for the list's Type column): one table for both. */
const KIND_BY_EXT = { doc: 'Word document', docx: 'Word document', xls: 'Excel spreadsheet', xlsx: 'Excel spreadsheet', ppt: 'PowerPoint presentation', pptx: 'PowerPoint presentation', odt: 'Document', ods: 'Spreadsheet', odp: 'Presentation', zip: 'ZIP archive', pdf: 'PDF' };
const KIND_BY_TYPE = { msword: 'doc', 'vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'vnd.ms-excel': 'xls', 'vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'vnd.ms-powerpoint': 'ppt', 'vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx', zip: 'zip', pdf: 'pdf' };
/** The kind's word ('Word document'), or '' when the table does not know the file. The extension is read first, then the media type. */
export function kindWord(type, filename) {
    const ext = (/\.([a-z0-9]+)$/i.exec(filename || '') || [])[1]?.toLowerCase();
    return KIND_BY_EXT[ext] || KIND_BY_EXT[KIND_BY_TYPE[(type || '').replace(/^application\//, '')]] || '';
}
