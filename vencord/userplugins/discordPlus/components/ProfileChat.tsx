/*
 * Discord+ Refined Dark — "Open chat" in Discord's profile popout (click someone's name or avatar).
 * SPDX-License-Identifier: CC-BY-NC-4.0
 *
 * Discord's popout only offers a "Message @…" box, so opening the chat meant typing something first. The button
 * is placed by the plugin's one webpack patch (index.tsx), at the spot Vencord's own ReviewDB plugin uses.
 */
import ErrorBoundary from "@components/ErrorBoundary";
import { UserStore } from "@webpack/common";

import { openDm, safe } from "../discordApi";
import { Icon } from "./Icons";

function ProfileChat({ user, onClose }: { user?: { id: string; }; onClose?(): void; }) {
    const me = safe(() => UserStore.getCurrentUser()?.id, undefined);
    if (!user?.id || user.id === me) return null;
    return (
        <button
            type="button"
            className="dp-profile-chat"
            onClick={() => {
                safe(() => onClose?.(), undefined);
                openDm(user.id);
            }}
        >
            <Icon name="message" size={16} />
            Open chat
        </button>
    );
}

export const ProfileChatButton = ErrorBoundary.wrap(ProfileChat, { noop: true });
