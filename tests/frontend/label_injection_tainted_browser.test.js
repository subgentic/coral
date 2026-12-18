// #4853, the tainted pass of the label-injection sweep (task #27852 split it from label_injection_browser, which is the planted pass and
// says what is checked): the same values are planted and the same pages opened with every shown text field of every API answer and
// live-feed message tainted, so what the dashboard does with ANY server string is tried, not only what a suite could plant. Tag pills
// must show the default colour when a colour is CSS. The body both suites share is helpers/label_injection.js.
//
// Expects CORAL_TEST_URL + CDP_PORT from the runner. Exit 0 / 1.
// cdp-timeout: 300 (a crawl of 22 pages: about 65 s alone, but 163 to 180 s at the stress mode's CPU x4, task #27852)
'use strict';

require('./helpers/label_injection').run('tainted');
