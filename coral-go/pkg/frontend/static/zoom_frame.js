/* Where an HTML preview's frame is put (task #26132). In the single-artifact viewer the frame goes into the zoom box (artifact_zoom.js) before it is connected: moving a connected frame there
 * dropped its document and loaded it again, so the plain preview's frame was made twice (a moment with none) and the scripts host frame loaded twice. Elsewhere (the detail pane) it is
 * appended as it was. Returns the element that now holds the frame in the wrapper. */
export function placeFrame(wrapper, frame, host = wrapper) {
    if (!host.closest('#artifact-viewer .artifact-viewer-body')) { wrapper.append(frame); return frame; }
    const viewport = document.createElement('div'), stage = document.createElement('div');
    viewport.className = 'artifact-zoom-viewport'; stage.className = 'artifact-zoom-stage';
    stage.append(frame); viewport.append(stage); wrapper.append(viewport);
    return viewport;
}
