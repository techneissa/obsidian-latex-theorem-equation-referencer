import CrossLinksPlugin from 'main';

/**
 * Remember the last hovered link, because a hover page preview doesn't tell which part of a note it displays.
 * See utils/rendered-block.ts.
 */
export const trackHoveredLink = (plugin: CrossLinksPlugin) => {
    plugin.registerEvent(
        // @ts-ignore: not in the public API
        plugin.app.workspace.on('hover-link', (event: { linktext?: string }) => {
            plugin.lastHoverLinktext = event?.linktext ?? null;
        })
    );
}
