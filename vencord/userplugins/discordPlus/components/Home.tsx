/*
 * Discord+ Refined Dark — the Home view that replaces the native Friends page.
 * SPDX-License-Identifier: CC-BY-NC-4.0
 */
import { ContextMenuApi, Menu, PrivateChannelSortStore, useMemo, useRef, useState } from "@webpack/common";

import {
    ConversationRow, friendStores, FriendRow, GroupRow, readConversations, readGroups, readRelationships, refreshAll,
    STATUS_LABEL, STATUS_ORDER, useClock, useStoreTick
} from "../data";
import {
    acceptFriendRequest, blockUser, ignoreUser, joinVoice, openChannel, openNativeAddFriend, openDm, openProfile, relativeTime, removeFriend, removeFriendRequest,
    startCall, unblockUser, unignoreUser, watchStream
} from "../discordApi";
import { editFriendNickname, hasFriendNickname, removeFriendNickname } from "../nicknames";
import { FriendFilter, settings, toggleFavorite } from "../settings";
import { Avatar, useEntrance } from "./common";
import type { HomePage } from "./Header";
import { Icon } from "./Icons";

type Sort = "smart" | "recent" | "name" | "status";

const FILTERS: { id: FriendFilter; label: string; }[] = [
    { id: "all", label: "All" },
    { id: "online", label: "Online" },
    { id: "recent", label: "Recent" },
    { id: "unread", label: "Unread" },
    { id: "favorites", label: "Favorites" },
    { id: "groups", label: "Groups" },
    { id: "pending", label: "Pending" },
    { id: "blocked", label: "Blocked" },
    { id: "ignored", label: "Ignored" }
];

const WEEK = 7 * 86400_000;

function matches(row: { name: string; username?: string; activity?: string; preview: string; note?: string; }, q: string) {
    return !q || `${row.name} ${row.username ?? ""} ${row.activity ?? ""} ${row.preview} ${row.note ?? ""}`.toLowerCase().includes(q);
}

function sortRows(rows: FriendRow[], sort: Sort) {
    const byName = (a: FriendRow, b: FriendRow) => a.name.localeCompare(b.name);
    const byStatus = (a: FriendRow, b: FriendRow) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
    return [...rows].sort((a, b) => {
        switch (sort) {
            case "recent": return b.lastAt - a.lastAt || byName(a, b);
            case "name": return byName(a, b);
            case "status": return byStatus(a, b) || byName(a, b);
            default:
                return Number(b.favorite) - Number(a.favorite)
                    || Number(b.unread > 0) - Number(a.unread > 0)
                    || byStatus(a, b)
                    || b.lastAt - a.lastAt
                    || byName(a, b);
        }
    });
}

function openFriendMenu(e: React.MouseEvent, row: FriendRow) {
    e.preventDefault();
    e.stopPropagation();
    ContextMenuApi.openContextMenu(e, () => (
        <Menu.Menu navId="dp-friend-menu" onClose={ContextMenuApi.closeContextMenu}>
            {row.kind !== "blocked" && <Menu.MenuItem id="dp-message" label="Message" action={() => openDm(row.id)} />}
            {row.kind === "friend" && <>
                <Menu.MenuItem id="dp-call" label="Call" action={() => startCall(row.id)} />
                <Menu.MenuItem id="dp-video-call" label="Video call" action={() => startCall(row.id, true)} />
            </>}
            <Menu.MenuItem id="dp-profile" label="View profile" action={() => openProfile(row.id)} />
            {row.kind === "friend" && <>
                <Menu.MenuItem
                    id="dp-favorite"
                    label={row.favorite ? "Remove from favorites" : "Add to favorites"}
                    action={() => toggleFavorite(row.id)}
                />
                <Menu.MenuItem id="dp-nickname" label="Edit Friend Nickname" action={() => editFriendNickname(row.id, row.username ?? row.name)} />
                {hasFriendNickname(row.id) && (
                    <Menu.MenuItem id="dp-nickname-remove" label="Remove Friend Nickname" action={() => removeFriendNickname(row.id)} />
                )}
            </>}
            <Menu.MenuSeparator />
            {row.kind === "friend" && <>
                <Menu.MenuItem id="dp-remove" label="Remove friend" color="danger" action={() => removeFriend(row.id, row.name)} />
                <Menu.MenuItem id="dp-block" label="Block" color="danger" action={() => blockUser(row.id, row.name)} />
            </>}
            {row.kind === "incoming" && <>
                <Menu.MenuItem id="dp-accept" label="Accept request" action={() => acceptFriendRequest(row.id)} />
                <Menu.MenuItem id="dp-ignore" label="Ignore request" action={() => removeFriendRequest(row.id)} />
                <Menu.MenuItem id="dp-block" label="Block" color="danger" action={() => blockUser(row.id, row.name)} />
            </>}
            {row.kind === "outgoing" && <>
                <Menu.MenuItem id="dp-cancel" label="Cancel request" action={() => removeFriendRequest(row.id)} />
                <Menu.MenuItem id="dp-block" label="Block" color="danger" action={() => blockUser(row.id, row.name)} />
            </>}
            {row.kind === "ignored" && <Menu.MenuItem id="dp-block" label="Block" color="danger" action={() => blockUser(row.id, row.name)} />}
            {row.kind === "blocked" && <Menu.MenuItem id="dp-unblock" label="Unblock" action={() => unblockUser(row.id)} />}
            {row.kind !== "blocked" && (row.ignored
                ? <Menu.MenuItem id="dp-unignore" label="Unignore" action={() => unignoreUser(row.id, row.name)} />
                : <Menu.MenuItem id="dp-ignore" label="Ignore" action={() => ignoreUser(row.id, row.name)} />)}
        </Menu.Menu>
    ));
}

/** The voice channel a friend is in, with Join / Watch. Buttons don't open the profile behind them. */
function CardVoice({ row }: { row: FriendRow; }) {
    const v = row.voice!;
    const stop = (e: React.SyntheticEvent) => e.stopPropagation();
    return (
        <div className={"dp-card-voice" + (v.here ? " dp-here" : "")} onClick={stop} onKeyDown={stop}>
            <Icon name={v.streaming ? "screen" : "speaker"} size={14} />
            <span className="dp-card-voice-place" title={v.place}>{v.place}</span>
            {v.streaming && <span className="dp-live">LIVE</span>}
            {v.here && <span className="dp-card-voice-here">You're here</span>}
            {v.streaming && (v.here || v.joinable) && (
                <button type="button" className="dp-voice-btn" title={`Watch ${row.name}'s stream`}
                    onClick={() => watchStream(row.id, v.guildId, v.channelId)}>Watch</button>
            )}
            {!v.here && v.joinable && (
                <button type="button" className="dp-voice-btn dp-join" title={`Join ${v.place}`}
                    onClick={() => joinVoice(v.channelId)}>Join</button>
            )}
        </div>
    );
}

function FriendCard({ row }: { row: FriendRow; }) {
    const { messagePreviews, showVoiceOnCards, showNotes } = settings.use(["messagePreviews", "showVoiceOnCards", "showNotes"]);
    const inVoice = showVoiceOnCards && !!row.voice;
    const subtitle = row.kind === "incoming" ? "Incoming friend request"
        : row.kind === "outgoing" ? "Outgoing friend request"
            : row.kind === "blocked" ? "Blocked"
                : row.kind === "ignored" ? "Ignored"
                : row.activity || (inVoice ? "In voice" : STATUS_LABEL[row.status]);
    // The card opens the profile; the chat button underneath opens the conversation.
    const activate = () => openProfile(row.id);
    const chat = (e: React.MouseEvent | React.KeyboardEvent) => {
        e.stopPropagation();
        openDm(row.id);
    };

    return (
        <div
            role="button"
            tabIndex={0}
            data-dp-enter=""
            className={"dp-card" + (row.status === "offline" ? " dp-offline" : "") + (row.unread ? " dp-has-unread" : "")}
            title={`View ${row.name}'s profile`}
            onClick={activate}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } }}
            onContextMenu={e => openFriendMenu(e, row)}
        >
            {/* Re-keyed per message so the flash replays for every new one. */}
            {row.liveAt > 0 && Date.now() - row.liveAt < 10_000 && <span key={row.liveAt} className="dp-card-flash" aria-hidden="true" />}
            <div className="dp-card-top">
                <Avatar src={row.avatar} name={row.name} status={row.kind === "blocked" ? null : row.status} />
                <div className="dp-card-names">
                    <span className="dp-card-name">
                        {row.name}
                        {row.favorite && <Icon name="star" size={12} className="dp-fav" />}
                    </span>
                    <span className="dp-card-sub">{subtitle}</span>
                    {showNotes && row.note && (
                        <span className="dp-card-note" title={`Your note: ${row.note}`}>
                            <Icon name="note" size={11} />
                            <span>{row.note}</span>
                        </span>
                    )}
                </div>
                <button
                    type="button"
                    className="dp-card-menu"
                    aria-label={`More options for ${row.name}`}
                    onClick={e => openFriendMenu(e, row)}
                >
                    <Icon name="more" size={16} />
                </button>
            </div>
            {inVoice && <CardVoice row={row} />}
            {(row.kind === "incoming" || row.kind === "outgoing") && (
                <div className="dp-request-actions">
                    {row.kind === "incoming" && (
                        <button
                            type="button"
                            className="dp-request-btn dp-accept"
                            title={`Accept ${row.name}'s friend request`}
                            onClick={e => { e.stopPropagation(); void acceptFriendRequest(row.id); }}
                        >
                            <Icon name="check" size={15} /> Accept
                        </button>
                    )}
                    <button
                        type="button"
                        className="dp-request-btn dp-deny"
                        title={row.kind === "incoming" ? "Ignore this request" : "Cancel your request"}
                        onClick={e => { e.stopPropagation(); void removeFriendRequest(row.id); }}
                    >
                        <Icon name="close" size={14} /> {row.kind === "incoming" ? "Deny" : "Cancel"}
                    </button>
                </div>
            )}
            {row.kind === "friend" && (
                <button
                    type="button"
                    className="dp-card-preview"
                    title={`Message ${row.name}`}
                    onClick={chat}
                    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}
                >
                    <Icon name="message" size={13} />
                    <span className="dp-card-preview-text">
                        {messagePreviews ? row.preview || "Open chat" : `Message ${row.name}`}
                    </span>
                    {row.unread > 0
                        ? <span className="dp-pill" aria-label={`${row.unread} unread`}>{row.unread > 99 ? "99+" : row.unread}</span>
                        : messagePreviews && <span className="dp-time">{relativeTime(row.lastAt)}</span>}
                </button>
            )}
        </div>
    );
}

function groupMatches(row: GroupRow, q: string) {
    return !q || `${row.name} ${row.memberNames} ${row.preview}`.toLowerCase().includes(q);
}

/** A group chat: who's in it, how many are online, the latest message. The whole card opens the chat. */
function GroupCard({ row }: { row: GroupRow; }) {
    const { messagePreviews } = settings.use(["messagePreviews"]);
    const open = () => openChannel(row.id);
    return (
        <div
            role="button"
            tabIndex={0}
            data-dp-enter=""
            className={"dp-card dp-group-card" + (row.online ? "" : " dp-offline") + (row.unread ? " dp-has-unread" : "")}
            title={`Open ${row.name}`}
            onClick={open}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }}
        >
            <div className="dp-card-top">
                <span className="dp-avatar-stack dp-group-avatars">
                    {row.avatars.map((a, i) => <Avatar key={i} src={a.src} name={a.name} size={30} />)}
                </span>
                <div className="dp-card-names">
                    <span className="dp-card-name">{row.name}</span>
                    <span className="dp-card-sub">
                        {row.memberIds.length + 1} members{row.online ? ` · ${row.online} online` : ""}
                    </span>
                </div>
            </div>
            <div className="dp-card-preview">
                <Icon name="message" size={13} />
                <span className="dp-card-preview-text">{messagePreviews ? row.preview || "Open chat" : "Open chat"}</span>
                {row.unread > 0
                    ? <span className="dp-pill" aria-label={`${row.unread} unread`}>{row.unread > 99 ? "99+" : row.unread}</span>
                    : messagePreviews && <span className="dp-time">{relativeTime(row.lastAt)}</span>}
            </div>
        </div>
    );
}

/**
 * Your favorite friends, always at the top of Discord+ home: one click opens the chat, right-click for their menu.
 * Online first; unread and voice shown on each.
 */
function FavoritesBar() {
    const tick = useStoreTick(friendStores);
    const { favorites, favoritesBar, showActivity } = settings.use(["favorites", "favoritesBar", "showActivity"]);
    const rows = useMemo(() => favoritesBar && favorites.length ? sortRows(readRelationships().friends.filter(r => r.favorite), "smart") : [], [tick, favorites, favoritesBar, showActivity]);
    if (!rows.length) return null;
    const ordered = [...rows].sort((a, b) => Number(a.status === "offline") - Number(b.status === "offline"));
    return (
        <nav className="dp-fav-bar" aria-label="Favorites">
            <span className="dp-fav-bar-label" title="Your favorites"><Icon name="star" size={15} /></span>
            <div className="dp-fav-bar-list">
                {ordered.map(r => (
                    <button
                        key={r.id}
                        type="button"
                        className={"dp-fav-chip" + (r.status === "offline" ? " dp-offline" : "") + (r.unread ? " dp-has-unread" : "")}
                        title={`Message ${r.name}${r.voice ? ` · in ${r.voice.place}` : r.activity ? ` · ${r.activity}` : ""}`}
                        onClick={() => openDm(r.id)}
                        onContextMenu={e => openFriendMenu(e, r)}
                    >
                        <Avatar src={r.avatar} name={r.name} status={r.status} size={26} />
                        <span className="dp-fav-chip-name">{r.name}</span>
                        {r.voice && <Icon name={r.voice.streaming ? "screen" : "speaker"} size={13} className="dp-fav-chip-voice" />}
                        {r.unread > 0 && <span className="dp-pill">{r.unread > 99 ? "99+" : r.unread}</span>}
                    </button>
                ))}
            </div>
        </nav>
    );
}

function FriendsView({ query, showClassic }: { query: string; showClassic(): void; }) {
    const tick = useStoreTick(() => [...friendStores(), PrivateChannelSortStore]);
    const { density, favorites, showActivity, showGroups } = settings.use(["density", "favorites", "showActivity", "showGroups"]);
    const [filter, setFilter] = useState<FriendFilter>((settings.store.defaultFilter as FriendFilter) ?? "all");
    const [sort, setSort] = useState<Sort>("smart");
    useClock(60_000);

    const data = useMemo(readRelationships, [tick, favorites, showActivity]);
    const allGroups = useMemo(() => showGroups ? readGroups() : [], [tick, showGroups]);
    const q = query.trim().toLowerCase();
    const groups = allGroups.filter(g => groupMatches(g, q));
    const now = Date.now();

    const pick = (f: FriendFilter): FriendRow[] => {
        switch (f) {
            case "online": return data.friends.filter(r => r.status !== "offline");
            case "recent": return data.friends.filter(r => r.lastAt && now - r.lastAt < WEEK);
            case "unread": return data.friends.filter(r => r.unread > 0);
            case "favorites": return data.friends.filter(r => r.favorite);
            case "groups": return [];
            case "pending": return data.pending;
            case "blocked": return data.blocked;
            case "ignored": return data.ignored;
            default: return data.friends;
        }
    };

    const rows = sortRows(pick(filter).filter(r => matches(r, q)), filter === "recent" && sort === "smart" ? "recent" : sort);
    // Groups get their own section: after Online in All, on their own in the Groups filter.
    const groupRows = filter === "groups" || filter === "all" ? groups : [];
    // Entrance on open, on filter / sort change, and once friends first arrive while Discord is still starting.
    const pageRef = useRef<HTMLDivElement>(null);
    useEntrance(pageRef, [filter, sort, rows.length > 0]);
    const sections: { title: string; rows?: FriendRow[]; groups?: GroupRow[]; }[] = filter === "groups"
        ? [{ title: "Groups", groups: groupRows }]
        : filter === "all" && sort !== "name"
            ? [
                { title: "Online", rows: rows.filter(r => r.status !== "offline") },
                { title: "Groups", groups: groupRows },
                { title: "Offline", rows: rows.filter(r => r.status === "offline") }
            ]
            : [
                { title: FILTERS.find(f => f.id === filter)!.label, rows },
                ...filter === "all" ? [{ title: "Groups", groups: groupRows }] : []
            ];
    const empty = !rows.length && !groupRows.length;

    return (
        <div ref={pageRef} className="dp-page">
            <FavoritesBar />
            <div className="dp-page-head" data-dp-enter="">
                <Icon name="friends" size={22} />
                <h1>Friends</h1>
                <span className="dp-muted">{data.friends.length} friends</span>
                <button type="button" className="dp-icon-btn dp-refresh" title="Refresh" aria-label="Refresh" onClick={refreshAll}>
                    <Icon name="refresh" size={17} />
                </button>
                <button
                    type="button"
                    className="dp-add-friend"
                    title="Add a friend by username (Discord's own Add Friend page)"
                    onClick={() => { showClassic(); openNativeAddFriend(); }}
                >
                    <Icon name="plus" size={16} />
                    Add Friend
                </button>
            </div>
            <div className="dp-toolbar" data-dp-enter="">
                <div className="dp-filters" role="group" aria-label="Filter friends">
                    {FILTERS.map(f => {
                        const count = f.id === "groups" ? allGroups.length : pick(f.id).length;
                        if ((f.id === "groups" || f.id === "pending" || f.id === "blocked" || f.id === "ignored") && !count && filter !== f.id) return null;
                        return (
                            <button
                                key={f.id}
                                type="button"
                                className={"dp-filter" + (filter === f.id ? " dp-active" : "")}
                                aria-pressed={filter === f.id}
                                onClick={() => setFilter(f.id)}
                            >
                                {f.label}
                                {f.id !== "all" && <span className="dp-count">{count}</span>}
                            </button>
                        );
                    })}
                </div>
                <select className="dp-select" value={sort} aria-label="Sort friends" onChange={e => setSort(e.currentTarget.value as Sort)}>
                    <option value="smart">Smart order</option>
                    <option value="recent">Recent messages</option>
                    <option value="status">Status</option>
                    <option value="name">Name A–Z</option>
                </select>
            </div>

            {data.error && <p className="dp-empty">{data.error}</p>}
            {!data.error && empty && (
                <p className="dp-empty">{q ? `No one matches “${query}”.` : filter === "groups" ? "No group chats." : filter === "pending" ? "No pending friend requests." : filter === "blocked" ? "You haven't blocked anyone." : filter === "ignored" ? "You haven't ignored anyone." : "No friends here yet."}</p>
            )}

            <div className={"dp-sections" + (density === "compact" ? " dp-compact" : "")}>
                {sections.filter(s => (s.rows ?? s.groups)!.length).map(s => (
                    <section key={s.title} aria-label={s.title}>
                        <h2 className="dp-section-title" data-dp-enter="">{s.title} — {(s.rows ?? s.groups)!.length}</h2>
                        <div className="dp-grid">
                            {s.rows?.map(r => <FriendCard key={r.id} row={r} />)}
                            {s.groups?.map(g => <GroupCard key={g.id} row={g} />)}
                        </div>
                    </section>
                ))}
            </div>
        </div>
    );
}

/** The header's Favorites tab: your favorite friends, always, online first. */
function FavoritesView({ query }: { query: string; }) {
    const tick = useStoreTick(friendStores);
    const { density, favorites, showActivity } = settings.use(["density", "favorites", "showActivity"]);
    useClock(60_000);
    const data = useMemo(readRelationships, [tick, favorites, showActivity]);
    const q = query.trim().toLowerCase();
    const all = data.friends.filter(r => r.favorite);
    const rows = sortRows(all.filter(r => matches(r, q)), "smart");
    const pageRef = useRef<HTMLDivElement>(null);
    useEntrance(pageRef, [rows.length > 0]);
    const sections = [
        { title: "Online", rows: rows.filter(r => r.status !== "offline") },
        { title: "Offline", rows: rows.filter(r => r.status === "offline") }
    ];

    return (
        <div ref={pageRef} className="dp-page">
            <div className="dp-page-head" data-dp-enter="">
                <Icon name="star" size={22} />
                <h1>Favorites</h1>
                <span className="dp-muted">{all.length} {all.length === 1 ? "favorite" : "favorites"}</span>
                <button type="button" className="dp-icon-btn dp-refresh" title="Refresh" aria-label="Refresh" onClick={refreshAll}>
                    <Icon name="refresh" size={17} />
                </button>
            </div>

            {data.error && <p className="dp-empty">{data.error}</p>}
            {!data.error && !rows.length && (
                <p className="dp-empty">
                    {q ? `No favorite matches “${query}”.` : "No favorites yet. Right-click a friend (or use ⋮ on their card) and choose Add to favorites."}
                </p>
            )}

            <div className={"dp-sections" + (density === "compact" ? " dp-compact" : "")}>
                {sections.filter(s => s.rows.length).map(s => (
                    <section key={s.title} aria-label={s.title}>
                        <h2 className="dp-section-title" data-dp-enter="">{s.title} — {s.rows.length}</h2>
                        <div className="dp-grid">
                            {s.rows.map(r => <FriendCard key={r.id} row={r} />)}
                        </div>
                    </section>
                ))}
            </div>
        </div>
    );
}

function ConversationItem({ row }: { row: ConversationRow; }) {
    return (
        <button type="button" data-dp-enter="" className={"dp-row" + (row.unread ? " dp-has-unread" : "")} onClick={() => openChannel(row.id)}>
            <Avatar src={row.avatar} name={row.name} status={row.group ? null : row.status} size={36} />
            <span className="dp-row-text">
                <span className="dp-row-title">
                    {row.name}
                    {row.group && <span className="dp-tag">{row.members} members</span>}
                    {!row.group && !row.friend && <span className="dp-tag">Not a friend</span>}
                </span>
                <span className="dp-row-sub">{row.preview || "Open conversation"}</span>
            </span>
            {row.unread > 0
                ? <span className="dp-pill">{row.unread > 99 ? "99+" : row.unread}</span>
                : <span className="dp-time">{relativeTime(row.lastAt)}</span>}
        </button>
    );
}

function MessagesView({ query }: { query: string; }) {
    const tick = useStoreTick(() => [...friendStores(), PrivateChannelSortStore]);
    useClock(60_000);
    const rows = useMemo(readConversations, [tick]);
    const q = query.trim().toLowerCase();
    const visible = rows.filter(r => matches(r, q));
    const pageRef = useRef<HTMLDivElement>(null);
    useEntrance(pageRef, [visible.length > 0]);

    return (
        <div ref={pageRef} className="dp-page">
            <FavoritesBar />
            <div className="dp-page-head" data-dp-enter="">
                <Icon name="message" size={22} />
                <h1>Messages</h1>
                <span className="dp-muted">Direct messages, group DMs and non-friends</span>
            </div>
            {!visible.length && <p className="dp-empty">{q ? `No conversations match “${query}”.` : "No conversations yet."}</p>}
            <div className="dp-list">
                {visible.map(r => <ConversationItem key={r.id} row={r} />)}
            </div>
        </div>
    );
}

export function Home({ left, top, page, query, showClassic }: {
    left: number;
    top: number;
    page: HomePage;
    query: string;
    showClassic(): void;
}) {
    return (
        <main className="dp-home" style={{ left, top }} aria-label="Discord+ home">
            <div className="dp-home-inner">
                {page === "messages" ? <MessagesView query={query} />
                    : page === "favorites" ? <FavoritesView query={query} />
                        : <FriendsView query={query} showClassic={showClassic} />}
            </div>
        </main>
    );
}
