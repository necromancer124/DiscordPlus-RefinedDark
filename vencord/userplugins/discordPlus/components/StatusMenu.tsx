/*
 * Discord+ Refined Dark — the menu on your own avatar: change your status, view your profile.
 * SPDX-License-Identifier: CC-BY-NC-4.0
 */
import { ContextMenuApi, Menu, SelfPresenceStore } from "@webpack/common";

import { openProfile, OWN_STATUSES, safe, setOwnStatus } from "../discordApi";

/** "Online", "Invisible"… for the avatar button's tooltip. */
export function ownStatusLabel(raw: string) {
    return OWN_STATUSES.find(s => s.value === raw)?.label;
}

export function openStatusMenu(e: React.MouseEvent, userId: string) {
    const current: string = safe(() => SelfPresenceStore.getStatus(), "");
    ContextMenuApi.openContextMenu(e, () => (
        <Menu.Menu navId="dp-status-menu" onClose={ContextMenuApi.closeContextMenu} aria-label="Your status">
            <Menu.MenuGroup>
                {OWN_STATUSES.map(s => (
                    <Menu.MenuRadioItem
                        key={s.value}
                        id={`dp-status-${s.value}`}
                        group="dp-own-status"
                        label={s.label}
                        checked={current === s.value}
                        action={() => {
                            // Discord keeps a menu open after picking a radio item.
                            ContextMenuApi.closeContextMenu();
                            setOwnStatus(s.value);
                        }}
                    />
                ))}
            </Menu.MenuGroup>
            <Menu.MenuSeparator />
            <Menu.MenuItem id="dp-own-profile" label="View profile" action={() => openProfile(userId)} />
        </Menu.Menu>
    ));
}
