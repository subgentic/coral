/* The startup graph keeps only this lazy mount; theme_init sets the mode before paint. */
import { importOnce } from './import_once.js';
export const mountToggle = row => { if (row) importOnce('./row_size.js').then(m => m.mountToggle(row)); };
