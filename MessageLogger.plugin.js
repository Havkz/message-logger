/**
 * @name Message Logger
 * @author havkz
 * @version 1.5.10
 * @description Local edited/deleted message history in Discord's original layout. No telemetry or external dependencies.
 */

const ID = 'Local Message Logger';
const KEY = 'entries';
const LIMIT = 500;
const TEXT_LIMIT = 4000;
const CACHE_LIMIT = 1500;
const DELETE_TTL = 120000;
const EVENTS = new Set(['MESSAGE_UPDATE', 'MESSAGE_DELETE', 'MESSAGE_DELETE_BULK']);
const CHAT = 'ol[data-list-id="chat-messages"]';
const CONTENT = '[id^="message-content-"]';
const LOCAL = '[data-lml-chat]';
const ROW = 'li[id^="chat-messages-"]';
const NAME = '[class*="username_"]';
const REACTION_COUNT = ':is([class^="reactionCount_"], [class*=" reactionCount_"], [class*="reactionInner_"] > span:last-child:not(.emoji))';
const EMOJI = '.emoji, [data-type="emoji"]';
const MEDIA_WRAPPER = '[class*="imageWrapper_"], [class*="videoWrapper_"], [class*="imageContainer_"], [class*="imageContent_"], [class*="clickableWrapper_"]';
let mediaFrameId = 0;
// Discord keeps the native username, timestamp and badges inside an H3 header.
const TAGS = new Set('li div h1 h2 h3 h4 h5 h6 span strong b em i s u small p pre code blockquote time br a img video source ol ul svg g path circle rect line polyline polygon ellipse defs lineargradient stop'.split(' '));
const ATTRS = new Set('class title aria-label aria-hidden role datetime dir alt width height viewBox d fill stroke stroke-width stroke-linecap stroke-linejoin points cx cy r x y x1 y1 x2 y2 rx ry offset stop-color data-lml-content data-dm-name-color'.split(' '));
const TEXT_STYLES = new Set('font-family font-size font-weight font-style font-variation-settings letter-spacing line-height display white-space vertical-align color margin-top margin-right --custom-display-name-styles-wrap --custom-display-name-styles-font-opacity'.split(' '));
const compareIds = (a, b) => a.length - b.length || a.localeCompare(b);

function messageData(message) {
    try {
        const author = message.author;
        const data = {
            type: message.type, timestamp: message.timestamp, nick: message.nick, colorString: message.colorString,
            author: author && {id: author.id, username: author.username, globalName: author.globalName ?? author.global_name,
                avatar: author.avatar, discriminator: author.discriminator, bot: author.bot,
                primaryGuild: author.primaryGuild, primary_guild: author.primaryGuild ?? author.primary_guild,
                displayNameStyles: author.displayNameStyles},
            attachments: message.attachments?.slice(0, 20), embeds: message.embeds?.slice(0, 10),
            reactions: message.reactions?.slice(0, 20), mentionRoles: message.mentionRoles,
            mentionChannels: message.mentionChannels, messageReference: message.messageReference
        };
        const json = JSON.stringify(data);
        return json.length <= 32000 ? JSON.parse(json) : undefined;
    } catch { return undefined; }
}

const MEDIA_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net', 'discord.com', 'images-ext-1.discordapp.net', 'images-ext-2.discordapp.net']);
function mediaUrl(value) {
    if (typeof value !== 'string' || value.length > 2000) return;
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password && !url.port && MEDIA_HOSTS.has(url.hostname)) return url;
    } catch { /* Invalid media source. */ }
}
const isGif = value => {
    const url = mediaUrl(value);
    return !!url && (/\.gif$/i.test(url.pathname) || url.searchParams.get('format') === 'gif');
};
const proxyUrl = item => [item?.proxyURL, item?.proxyUrl, item?.proxy_url, item?.url].find(value => mediaUrl(value));

function messageMedia(message) {
    const result = [];
    for (const attachment of Array.isArray(message?.attachments) ? message.attachments.slice(0, 20) : []) {
        const url = proxyUrl(attachment);
        if (!url) continue;
        const type = attachment.contentType ?? attachment.content_type ?? '';
        const filename = attachment.filename ?? mediaUrl(url).pathname;
        const video = /^video\//i.test(type) || /\.(?:mp4|webm|mov)$/i.test(filename);
        if (video || /^image\//i.test(type) || /\.(?:gif|png|jpe?g|webp|avif|bmp)$/i.test(filename)) {
            result.push({url, original: mediaUrl(attachment.url) && attachment.url, video, width: attachment.width, height: attachment.height, alt: attachment.description});
        }
    }
    for (const embed of Array.isArray(message?.embeds) ? message.embeds.slice(0, 10) : []) {
        const image = embed?.image ?? embed?.thumbnail;
        const poster = proxyUrl(image);
        const video = embed?.type === 'gifv' && proxyUrl(embed.video);
        if (video) result.push({url: video, video: true, gif: true, poster, width: embed.video.width, height: embed.video.height});
        else if (poster && (embed.type === 'image' || embed.type === 'gifv' || embed.image || isGif(poster))) {
            result.push({url: poster, width: image.width, height: image.height});
        }
    }
    return result;
}

function safeAttribute(name, value) {
    if (typeof value !== 'string' || value.length > 2000) return false;
    if (ATTRS.has(name)) return name !== 'role' || value !== 'button';
    if (name === 'href') return /^https?:\/\//i.test(value);
    return (name === 'src' || name === 'poster') && !!mediaUrl(value);
}

function emojiBackground(value) {
    if (typeof value !== 'string' || value.length > 400) return;
    const source = /^url\(["']?([^"'()]+)["']?\)$/.exec(value)?.[1];
    if (!source) return;
    const url = mediaUrl(source.startsWith('/assets/') ? `https://discord.com${source}` : source);
    if (url && ((url.hostname === 'discord.com' && /^\/assets\/[\w.-]+\.(?:svg|png|webp)$/i.test(url.pathname)) ||
        /^\/emojis\/\d+\.(?:png|webp|gif)$/i.test(url.pathname))) return `url("${url.href}")`;
}

// Store a bounded, inert DOM description, never HTML or React objects.
function copyLayout(row, content) {
    let nodes = 0, size = 0, overflow = false;
    function visit(node, depth) {
        if (++nodes > 300 || depth > 24) { overflow = true; return null; }
        if (node.nodeType === 3) {
            size += node.nodeValue.length;
            if (size > 24000) { overflow = true; return null; }
            return node.nodeValue;
        }
        if (node.nodeType !== 1 || !TAGS.has(node.localName.toLowerCase()) || node.matches(`${LOCAL}, [class*="buttonContainer_"], [class*="buttons_"]`)) return null;
        const attrs = {};
        for (const {name, value} of node.attributes) if (safeAttribute(name, value)) {attrs[name] = value; size += value.length;}
        if (node.matches('img') && node.matches(EMOJI) && !attrs.src) {
            const source = node.currentSrc || node.src;
            if (safeAttribute('src', source)) { attrs.src = source; size += source.length; }
        }
        if (size > 24000) { overflow = true; return null; }
        if (node === content) attrs['data-lml-content'] = '';
        const textStyles = {};
        if (node.matches('.emoji[role="img"]')) {
            const background = emojiBackground(node.style.backgroundImage);
            if (background) {
                textStyles['background-image'] = background;
                size += background.length;
            }
        }
        for (const property of node.style) if (TEXT_STYLES.has(property)) {
            const value = node.style.getPropertyValue(property);
            if (value.length < 400) {textStyles[property] = value; size += value.length;}
        }
        // PlatformIndicators positions its badge through native header IDs, which snapshots deliberately omit.
        if (node.matches('.platform-indicator')) {
            const computed = node.ownerDocument.defaultView.getComputedStyle(node);
            for (const property of ['margin-top', 'margin-right', 'vertical-align']) {
                textStyles[property] = computed.getPropertyValue(property);
                size += textStyles[property].length;
            }
        }
        if (size > 24000) { overflow = true; return null; }
        const paint = node.matches(NAME) ? node.ownerDocument.defaultView.getComputedStyle(node).color : undefined;
        const children = [];
        for (const child of node.childNodes) {
            if (overflow) break;
            const result = visit(child, depth + 1);
            if (result !== null) children.push(result);
        }
        return {tag: node.localName, svg: node.namespaceURI === 'http://www.w3.org/2000/svg', attrs, textStyles, paint, children};
    }
    const layout = visit(row, 0);
    return overflow ? undefined : layout;
}

function restoreLayout(layout, doc, allowMediaOnly = false) {
    let nodes = 0, size = 0, overflow = false;
    function visit(data, depth) {
        if (++nodes > 300 || depth > 24) {overflow = true; return null;}
        if (typeof data === 'string') {
            size += data.length;
            if (size > 24000) {overflow = true; return null;}
            return doc.createTextNode(data);
        }
        if (!data || typeof data.tag !== 'string' || !TAGS.has(data.tag.toLowerCase()) || !Array.isArray(data.children)) return null;
        const node = data.svg ? doc.createElementNS('http://www.w3.org/2000/svg', data.tag) : doc.createElement(data.tag);
        for (const [name, value] of Object.entries(data.attrs ?? {})) {
            if (!safeAttribute(name, value)) continue;
            size += value.length;
            if (size > 24000) {overflow = true; return null;}
            node.setAttribute(name, value);
        }
        for (const [property, value] of Object.entries(data.textStyles ?? {})) {
            if (property === 'background-image' && node.matches('.emoji[role="img"]')) {
                const background = emojiBackground(value);
                if (background) {
                    size += background.length;
                    if (size > 24000) {overflow = true; return null;}
                    Object.assign(node.style, {backgroundImage: background, backgroundSize: 'contain', backgroundRepeat: 'no-repeat', backgroundPosition: 'center'});
                }
                continue;
            }
            if (TEXT_STYLES.has(property) && typeof value === 'string' && value.length < 400) {
                size += value.length;
                if (size > 24000) {overflow = true; return null;}
                node.style.setProperty(property, value);
            }
        }
        // Older snapshots painted the whole header, making server tags inherit a black text fill.
        if (node.matches(NAME) && typeof data.paint === 'string' && data.paint.length < 100) {
            node.style.setProperty('color', data.paint, 'important');
            node.style.setProperty('-webkit-text-fill-color', data.paint, 'important');
        }
        for (const child of data.children) {
            if (overflow) break;
            const result = visit(child, depth + 1);
            if (result) node.append(result);
        }
        return node;
    }
    const row = visit(layout, 0);
    return !overflow && row?.tagName === 'LI' && (allowMediaOnly || row.querySelector('[data-lml-content]')) ? row : null;
}

const styles = `
.lml-reaction-emoji { display: inline-block !important; flex: 0 0 16px; width: 16px; height: 16px; vertical-align: middle; object-fit: contain; font: 16px/1 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif; -webkit-text-fill-color: initial; }
.local-message-logger { color: var(--text-normal, var(--text-default)); }
.local-message-logger p { margin: 0 0 12px; }
.local-message-logger button { padding: 6px 12px; border: 1px solid var(--border-subtle); border-radius: 6px; background: var(--background-mod-subtle); color: inherit; cursor: pointer; }
.local-message-logger button:hover { background: var(--background-mod-strong); }
.local-message-logger button:focus-visible { outline: 2px solid var(--text-link); outline-offset: 2px; }
${LOCAL} { overflow-wrap: anywhere; list-style: none; }
html [data-lml-deleted], html [data-lml-deleted] * { color: var(--text-danger, var(--status-danger, #f23f42)) !important; -webkit-text-fill-color: currentColor !important; }
[data-lml-rows] { display: contents; }
[data-lml-media-fallback] { display: block; max-width: 100%; height: auto; }
[data-lml-media] { pointer-events: auto !important; }
[data-lml-native=deleted] [data-lml-media] {
    box-shadow: 0 0 0 2px #e66a74, 0 0 12px 3px rgba(230, 83, 96, .48);
}
[data-lml-native=deleted]:has([data-lml-media]), [data-lml-native=deleted] :has([data-lml-media]) { overflow: visible !important; }
@supports (top: anchor(top)) {
    [data-lml-native=deleted] [data-lml-media-framed] { box-shadow: none; }
    [data-lml-media-frame] {
        position: absolute; z-index: 3; pointer-events: none;
        inset: anchor(top) anchor(right) anchor(bottom) anchor(left);
        border-radius: 4px;
        box-shadow: 0 0 0 2px #e66a74, 0 0 12px 3px rgba(230, 83, 96, .48);
    }
}
img[data-lml-media], [data-lml-gif-preview] { cursor: pointer; visibility: visible !important; }
[data-lml-photo-dialog] { max-width: none; max-height: none; padding: 0; border: 0; background: transparent; overflow: hidden; }
[data-lml-photo-dialog]::backdrop { background: rgba(0, 0, 0, .85); }
[data-lml-photo-dialog] :is(img, video) { display: block; max-width: 90vw; max-height: 90vh; object-fit: contain; }
[data-lml-photo-dialog] img { cursor: zoom-in; }
[data-lml-photo-dialog] img[data-zoomed] { transform: scale(2); cursor: zoom-out; }
[data-lml-photo-dialog] button { position: absolute; z-index: 1; top: 8px; right: 8px; border: 0; border-radius: 6px; padding: 6px 10px; background: #202127; color: white; cursor: pointer; }
[data-lml-gif-preview] { display: block !important; opacity: 1 !important; }
[data-lml-native] [data-lml-media]:focus-visible, [data-lml-native] a:focus-visible > [data-lml-media] { outline: 2px solid var(--text-link, currentColor); outline-offset: 2px; }
html [data-lml-native=deleted] [data-lml-content], html [data-lml-native=deleted] [data-lml-content] * { color: var(--text-danger, var(--status-danger, #f23f42)) !important; -webkit-text-fill-color: currentColor !important; }
html [data-lml-native=edited] [data-lml-content], html [data-lml-native=edited] [data-lml-content] * { color: var(--text-muted, var(--text-secondary, #9da2aa)) !important; -webkit-text-fill-color: currentColor !important; }
`;

module.exports = class LocalMessageLogger {
    entries = [];
    recent = new Map();
    chatNodes = new Map();
    markedContents = new Set();
    frame = null;
    listeners = new Set();
    pending = [];
    timer = null;
    storage = null;
    session = null;
    lastWrite = Promise.resolve();
    storageWarning = false;
    nativeLayouts = new WeakMap();
    nativeContext = null;
    nativeModules = undefined;
    renderBudget = 0;
    localDeletes = new Map();
    deleteTimer = null;

    openStorage() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open('havkz-local-message-logger', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('log');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async read() {
        const db = await this.storage;
        return new Promise((resolve, reject) => {
            const request = db.transaction('log').objectStore('log').get(KEY);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async save(snapshot) {
        const db = await this.storage;
        await new Promise((resolve, reject) => {
            const transaction = db.transaction('log', 'readwrite');
            transaction.oncomplete = resolve;
            transaction.onabort = () => reject(transaction.error);
            transaction.objectStore('log').put(snapshot, KEY);
        });
    }

    async start() {
        if (this.session) return;
        const {Data, DOM, Webpack, UI} = BdApi;
        const messages = Webpack.getStore('MessageStore');
        const dispatcher = messages?._dispatcher;
        if (typeof messages?.getMessage !== 'function' || typeof dispatcher?.addInterceptor !== 'function' || !Array.isArray(dispatcher._interceptors)) {
            UI.showToast('Message Logger: Discords Nachrichtenmodule wurden nicht gefunden.', {type: 'error'});
            return;
        }
        const session = this.session = {};
        let saved;
        try {
            this.storage ??= this.openStorage();
            await this.lastWrite;
            saved = await this.read() ?? Data.load(ID, KEY);
        } catch (error) {
            if (this.session !== session) return;
            this.storage = null;
            this.reportStorageError(error);
        }
        if (this.session !== session) return;
        if (Array.isArray(saved)) this.setEntries(saved.filter(entry =>
            (entry?.type === 'edited' || entry?.type === 'deleted') && Number.isFinite(entry.time) && Math.abs(entry.time) <= 8.64e15 && typeof entry.before === 'string').slice(0, LIMIT));
        DOM.addStyle(ID, styles);
        this.patchDeletes();
        const channels = Webpack.getStore('ChannelStore');
        // Observe the dispatcher that owns MessageStore, before it mutates the cache.
        const intercept = (event) => {
            if (this.session !== session) return false;
            try {
                if (event?.type === 'MESSAGE_CREATE') {
                    const message = event.message;
                    const channelId = message?.channel_id ?? message?.channelId ?? event.channelId ?? event.channel_id;
                    if (!event.optimistic) this.remember(channelId, message);
                    return false;
                }
                if (!EVENTS.has(event?.type)) return false;
                this.enqueue(this.capture(event, messages, channels));
            } catch (error) {
                console.error(`[${ID}] Nachricht konnte nicht gelesen werden`, error);
            }
            return false;
        };
        dispatcher.addInterceptor(intercept);
        this.unpatch = () => {
            const index = dispatcher._interceptors.indexOf(intercept);
            if (index >= 0) dispatcher._interceptors.splice(index, 1);
        };
        this.watchChat(Webpack.getStore('SelectedChannelStore'));
    }

    stop() {
        this.session = null;
        this.unpatch?.();
        this.unpatch = null;
        this.unpatchDeletes?.();
        this.unpatchDeletes = null;
        clearTimeout(this.deleteTimer);
        this.deleteTimer = null;
        this.localDeletes.clear();
        this.stopChat?.();
        this.stopChat = null;
        clearTimeout(this.imageOpenTimer);
        this.imageDialog?.remove();
        this.imageDialog = null;
        this.recent.clear();
        this.nativeContext = null;
        this.nativeModules = undefined;
        this.nativeLayouts = new WeakMap();
        this.flush(false);
        BdApi.DOM.removeStyle(ID);
    }

    remember(channelId, message) {
        if (!channelId || !message?.id || typeof message.content !== 'string') return;
        const key = `${channelId}:${message.id}`;
        const {id, author, content} = message;
        this.recent.delete(key);
        this.recent.set(key, {id, author: {id: author?.id, globalName: author?.globalName ?? author?.global_name, username: author?.username}, content: content.slice(0, TEXT_LIMIT), nativeData: message.nativeData ?? messageData(message)});
        if (this.recent.size > CACHE_LIMIT) this.recent.delete(this.recent.keys().next().value);
    }

    enqueue(records) {
        if (!records.length) return;
        for (let i = records.length - 1; i >= 0; i--) this.pending.push(records[i]);
        if (this.pending.length > LIMIT) this.pending.splice(0, this.pending.length - LIMIT);
        this.timer ??= setTimeout(() => this.flush(), 1000);
        this.scheduleChat();
    }

    patchDeletes() {
        const {Webpack, Patcher, UI} = BdApi;
        const patches = [];
        try {
            const http = Webpack.getModule?.(value => value && !value.Request &&
                ['get', 'post', 'put', 'patch', 'del'].every(key => typeof value[key] === 'function'), {searchExports: true});
            if (!http || !Patcher?.instead) throw new Error('Discord HTTP module or Patcher unavailable');
            for (const method of ['del', 'post']) {
                const unpatch = Patcher.instead(ID, http, method, (context, args, original) => {
                    const request = args[0];
                    const path = typeof request?.url === 'string' ? request.url : '';
                    const match = /^(?:\/api(?:\/v\d+)?)?\/channels\/(\d+)\/messages\/(\d+|bulk-delete)$/.exec(path);
                    const ids = method === 'del' && match?.[2] !== 'bulk-delete' ? [match?.[2]] :
                        method === 'post' && match?.[2] === 'bulk-delete' ? request.body?.messages : null;
                    const run = () => original.apply(context, args);
                    if (!match || !Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => typeof id !== 'string' || !/^\d+$/.test(id))) return run();
                    return this.withLocalDelete(match[1], ids, run);
                });
                if (typeof unpatch !== 'function') throw new Error(`Could not patch HTTP ${method}`);
                patches.push(unpatch);
            }
            this.unpatchDeletes = () => { for (const unpatch of patches) unpatch(); };
        } catch (error) {
            for (const unpatch of patches) unpatch();
            UI.showToast('Message Logger: Lokale Löschungen können nicht erkannt werden.', {type: 'warning'});
        }
    }

    pruneDeletes() {
        clearTimeout(this.deleteTimer);
        this.deleteTimer = null;
        const now = Date.now(), account = this.currentUserId();
        const released = [];
        for (const [key, marker] of this.localDeletes) {
            if (marker.account === account && marker.expires > now) continue;
            this.localDeletes.delete(key);
            if (marker.account === account && !marker.confirmed && marker.held) released.push(marker.held);
        }
        while (this.localDeletes.size > CACHE_LIMIT) {
            const key = this.localDeletes.keys().next().value;
            const marker = this.localDeletes.get(key);
            this.localDeletes.delete(key);
            if (!marker.confirmed && marker.held) released.push(marker.held);
        }
        this.enqueue(released);
        if (this.localDeletes.size) this.deleteTimer = setTimeout(() => this.pruneDeletes(), 30000);
    }

    withLocalDelete(channelId, ids, run) {
        this.pruneDeletes();
        const account = this.currentUserId(), session = this.session, token = {};
        const markers = [];
        for (const id of new Set(ids)) {
            const key = `${channelId}:${id}`;
            let marker = this.localDeletes.get(key);
            if (!marker) this.localDeletes.set(key, marker = {account, expires: 0, attempts: new Set(), confirmed: false, held: null});
            marker.expires = Date.now() + DELETE_TTL;
            this.localDeletes.delete(key);
            this.localDeletes.set(key, marker);
            marker.attempts.add(token);
            markers.push({key, id, marker});
        }
        this.pruneDeletes();
        const finish = success => {
            if (!session || this.session !== session || this.currentUserId() !== account) return;
            for (const {key, id, marker} of markers) {
                marker.attempts.delete(token);
                if (success) {
                    marker.confirmed = true;
                    marker.held = null;
                    marker.expires = Date.now() + DELETE_TTL;
                    this.forgetMessage(channelId, id);
                } else if (this.localDeletes.get(key) === marker && !marker.confirmed && !marker.attempts.size) {
                    this.localDeletes.delete(key);
                    if (marker.held) this.enqueue([marker.held]);
                }
            }
            this.pruneDeletes();
        };
        let result;
        try { result = run(); }
        catch (error) { finish(false); throw error; }
        // Observe the actual HTTP promise. MessageActions resolves before its DELETE finishes.
        if (typeof result?.then === 'function') {
            Promise.resolve(result).then(response => finish(response?.ok !== false && !(response?.status >= 400)), () => finish(false))
                .catch(error => console.error(`[${ID}] Löschursprung konnte nicht aktualisiert werden`, error));
        } else finish(result?.ok !== false && !(result?.status >= 400));
        return result;
    }

    forgetMessage(channelId, id) {
        this.forgetEntries(entry => entry.channelId !== channelId || entry.messageId !== id);
    }

    forgetEntries(keep) {
        this.pending = this.pending.filter(keep);
        const entries = this.entries.filter(keep);
        if (entries.length !== this.entries.length) {
            this.setEntries(entries);
            this.persist(entries);
        } else this.scheduleChat();
    }

    currentUserId() {
        return typeof BdApi === 'undefined' ? undefined : BdApi.Webpack.getStore('UserStore')?.getCurrentUser?.()?.id;
    }

    capture(event, messages, channels) {
        const ownId = this.currentUserId();
        const edited = event.type === 'MESSAGE_UPDATE';
        const incoming = edited ? event.message : null;
        const channelId = incoming?.channel_id ?? incoming?.channelId ?? event.channelId ?? event.channel_id;
        const ids = edited ? [incoming?.id] : event.type === 'MESSAGE_DELETE_BULK' ? event.ids : [event.id];
        if (!channelId || !Array.isArray(ids)) return [];
        if (edited && typeof incoming?.content !== 'string' && !Array.isArray(incoming?.embeds) && !Array.isArray(incoming?.attachments)) return [];
        const records = [];
        const time = Date.now();
        const channel = channels?.getChannel?.(channelId);
        const seen = new Set();
        for (const id of ids) {
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const key = `${channelId}:${id}`;
            const message = messages.getMessage(channelId, id) ?? this.recent.get(key);
            if (!edited) this.recent.delete(key);
            else if (message || typeof incoming.content === 'string') {
                // GIF embed metadata may arrive after the initial message.
                const {nativeData, ...previous} = message ?? {};
                this.remember(channelId, {...nativeData, ...previous, ...incoming, author: incoming.author ?? message?.author});
            }
            if (edited && typeof incoming.content !== 'string') continue;
            if (edited && ownId && (message?.author?.id ?? incoming?.author?.id) === ownId) continue;
            if (!edited && event.local === true) { this.forgetMessage(channelId, id); continue; }
            const marker = !edited && this.localDeletes.get(key);
            const local = marker && marker.account === ownId && marker.expires > time;
            if (local && marker.confirmed) { this.forgetMessage(channelId, id); continue; }
            if (!message || (edited && (typeof message.content !== 'string' || message.content === incoming.content))) continue;
            const data = message.nativeData ?? messageData(message);
            const mediaOnly = !edited && !message.content && messageMedia(data).length > 0;
            if (!edited && !message.content && !mediaOnly) continue;
            const rowId = `chat-messages-${channelId}-${id}`;
            const doc = typeof document === 'undefined' ? null : document;
            const content = doc?.getElementById(`message-content-${id}`);
            const row = content?.closest(ROW) ?? (mediaOnly ? doc?.getElementById(rowId) : null);
            if (row) this.learnRenderer(row);
            const entry = {
                type: edited ? 'edited' : 'deleted',
                time,
                author: String(message.author?.globalName ?? message.author?.global_name ?? message.author?.username ?? 'Unbekannt').slice(0, 100),
                authorId: message.author?.id,
                channel: String(channel?.name || 'Direktnachricht / Chat').slice(0, 100),
                channelId,
                messageId: id,
                layout: row?.id === rowId ? copyLayout(row, content) : undefined,
                message: data,
                before: typeof message.content === 'string' ? message.content.slice(0, TEXT_LIMIT) : '',
                after: edited ? incoming.content.slice(0, TEXT_LIMIT) : null
            };
            if (local) marker.held ??= entry;
            else records.push(entry);
            if (records.length === LIMIT) break;
        }
        return records;
    }

    setEntries(entries) {
        this.entries = entries;
        for (const notify of this.listeners) notify();
        this.scheduleChat();
    }

    scheduleChat = () => {
        if (this.renderChat && this.frame === null) this.frame = requestAnimationFrame(() => {
            this.frame = null;
            this.renderChat?.();
        });
    };

    watchChat(selected) {
        const root = typeof document !== 'undefined' && (document.getElementById('app-mount') || document.body);
        if (!root || !selected?.getChannelId) return;
        this.renderChat = () => {
            const channelId = selected.getChannelId();
            const list = root.querySelector(CHAT);
            this.drawChat(list, channelId);
        };
        const observer = new MutationObserver(records => {
            if (!this.pending.length && !this.entries.length) return;
            if (records.some(record => {
                const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
                if (target?.closest(LOCAL)) return false;
                if (record.type !== 'childList') return !!target?.closest(CHAT);
                return [...record.addedNodes, ...record.removedNodes].some(node =>
                    node.nodeType === 1 && !node.matches(LOCAL) &&
                    (target?.closest(CHAT) || node.matches(CHAT) || node.querySelector(CHAT)));
            })) this.scheduleChat();
        });
        observer.observe(root, {childList: true, subtree: true, characterData: true,
            attributes: true, attributeFilter: ['id', 'data-list-id', 'data-list-item-id']});
        root.addEventListener('contextmenu', this.openLoggedMessageMenu, true);
        root.addEventListener('click', this.onLoggedMessageClick, true);
        selected.addChangeListener?.(this.scheduleChat);
        this.stopChat = () => {
            root.removeEventListener('contextmenu', this.openLoggedMessageMenu, true);
            root.removeEventListener('click', this.onLoggedMessageClick, true);
            observer.disconnect();
            selected.removeChangeListener?.(this.scheduleChat);
            if (this.frame !== null) cancelAnimationFrame(this.frame);
            this.frame = this.renderChat = null;
            this.drawChat(null, null);
        };
        this.scheduleChat();
    }

    onLoggedMessageClick = event => {
        if (!this.session || event.defaultPrevented || event.button !== 0 || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
        const entry = event.target?.closest?.('li[data-lml-native]')?.lmlEntry;
        if (!entry || (!this.pending.includes(entry) && !this.entries.includes(entry))) return;
        const {Plugins} = BdApi;
        if (!Plugins?.isEnabled?.('MessageUtilities')) return;
        const plugin = Plugins.get?.('MessageUtilities');
        const settings = (plugin?.instance ?? plugin)?.settings;
        const binding = settings?.bindings?.Delete_Message;
        if (!settings?.bindingsState?.Delete_Message || binding?.click !== 0 || binding.keycombo?.length !== 1 || binding.keycombo[0] !== 17) return;
        // MessageUtilities listens on real React messages. A restored copy only exists locally.
        event.preventDefault();
        event.stopPropagation();
        if (entry.type === 'deleted') this.forgetMessage(entry.channelId, entry.messageId);
        else this.forgetEntries(candidate => candidate !== entry);
    };

    openLoggedMessageMenu = event => {
        const row = event.target?.closest?.('li[data-lml-chat="deleted"]');
        const entry = row?.lmlEntry;
        if (!entry || this.chatNodes.get(entry.messageId) !== row) return;
        const {ContextMenu, UI} = BdApi;
        if (!ContextMenu?.buildMenu || !ContextMenu.open) return;
        const session = this.session;
        const account = this.currentUserId();
        const active = () => this.session === session && session && this.currentUserId() === account &&
            (this.entries.includes(entry) || this.pending.includes(entry));
        if (!active()) return;
        event.preventDefault();
        event.stopPropagation();
        ContextMenu.open(event, ContextMenu.buildMenu([{
            id: 'lml-delete-local', label: 'Nachricht löschen', danger: true, action: () => {
                if (!active()) return;
                UI.showConfirmationModal('Nachricht löschen?', 'Nur die lokale Kopie und ihre früheren Fassungen werden entfernt.', {
                    confirmText: 'Löschen', cancelText: 'Abbrechen', danger: true, onConfirm: () => {
                        if (active()) this.forgetMessage(entry.channelId, entry.messageId);
                    }
                });
            }
        }]));
    };

    drawChat(list, channelId) {
        this.renderBudget = 1;
        const ownId = this.currentUserId();
        const wanted = new Map();
        const firstRow = list?.querySelector?.(ROW);
        if (firstRow) this.learnRenderer(firstRow);
        else if (list && (this.pending.length || this.entries.length)) this.learnRenderer(list);
        // The channel store can update before Discord replaces the old message list.
        const renderedChannel = firstRow?.id.match(/^chat-messages-(\d+)-\d+$/)?.[1];
        if (list && (!renderedChannel || renderedChannel === channelId)) {
            for (const records of [this.pending.slice().reverse(), this.entries]) {
                for (const entry of records) {
                    if (entry.type === 'edited' && ownId && entry.authorId === ownId) continue;
                    if (entry.channelId !== channelId || typeof entry.messageId !== 'string' || !/^\d+$/.test(entry.messageId)) continue;
                    const versions = wanted.get(entry.messageId) ?? [];
                    versions.push(entry);
                    wanted.set(entry.messageId, versions);
                }
            }
        }
        const visible = new Map();
        if (wanted.size) {
            for (const content of list.querySelectorAll(CONTENT)) {
                const id = content.id.slice('message-content-'.length);
                const row = content.closest(ROW);
                if (row && row.id.endsWith(`-${id}`) && /^\d+$/.test(id)) visible.set(id, {content, row});
            }
        }
        const anchors = [...visible].filter(([, {row}]) => row.parentElement === list);
        const tail = list?.lastElementChild?.matches('[class*="scrollerSpacer_"]') ? list.lastElementChild : null;
        const placed = new Map();
        const marked = new Set();
        for (const id of [...wanted.keys()].sort((a, b) => compareIds(b, a))) {
            const versions = wanted.get(id);
            const deleted = versions.find(entry => entry.type === 'deleted');
            const content = visible.get(id)?.content;
            if (!deleted && !content) { wanted.delete(id); continue; }
            const nativeRow = deleted && !content && !deleted.before && list.ownerDocument.getElementById(`chat-messages-${channelId}-${id}`);
            if (deleted && (content || (nativeRow && list.contains(nativeRow)))) {
                // Discord may not have committed its removal yet. Never show a duplicate.
                if (content) {
                    if (!content.hasAttribute('data-lml-deleted')) content.setAttribute('data-lml-deleted', 'true');
                    marked.add(content);
                }
                this.chatNodes.get(id)?.lmlHistory?.remove();
                this.chatNodes.get(id)?.remove();
                this.chatNodes.delete(id);
                continue;
            }
            const type = deleted ? 'deleted' : 'edited';
            const edits = versions.filter(entry => entry.type === 'edited').reverse();
            const signature = JSON.stringify([deleted?.author, deleted?.before, edits.map(entry => [entry.time, entry.before, !!entry.layout])]);
            let node = this.chatNodes.get(id);
            if (!node || node.dataset.lmlChat !== type || (deleted && node.lmlEntry !== deleted)) {
                node?.lmlHistory?.remove();
                node?.remove();
                node = deleted ? this.nativeVersion(deleted, 'deleted', list.ownerDocument) : list.ownerDocument.createElement('div');
                if (!node) { wanted.delete(id); continue; }
                node.dataset.lmlChat = type;
                node.dataset.lmlMessageId = id;
                node.lmlEntry = deleted;
                this.chatNodes.set(id, node);
            }
            if (node.lmlSignature !== signature) {
                const doc = list.ownerDocument;
                const history = this.versionHistory(edits, doc);
                const complete = history.children.length === edits.length;
                if (deleted) {
                    node.lmlHistory?.remove();
                    node.lmlHistory = edits.length ? history : null;
                } else {
                    node.setAttribute('data-lml-rows', '');
                    node.replaceChildren(...history.childNodes);
                }
                node.lmlSignature = complete ? signature : null;
            }
            if (!deleted) {
                const target = visible.get(id).row;
                if (target.previousElementSibling !== node) target.before(node);
                if (target.parentElement === list) placed.set(target, node);
            } else {
                const anchor = anchors.find(([messageId]) => compareIds(messageId, id) > 0)?.[1].row ?? tail;
                const next = placed.get(anchor) ?? anchor;
                if (node.parentElement !== list || node.nextElementSibling !== next) list.insertBefore(node, next);
                if (node.lmlHistory && node.previousElementSibling !== node.lmlHistory) list.insertBefore(node.lmlHistory, node);
                placed.set(anchor, node.lmlHistory ?? node);
            }
        }
        for (const [id, node] of this.chatNodes) if (!wanted.has(id)) {
            node.lmlHistory?.remove();
            node.remove();
            this.chatNodes.delete(id);
        }
        for (const content of this.markedContents) if (!marked.has(content)) content.removeAttribute('data-lml-deleted');
        this.markedContents = marked;
    }

    learnRenderer(row) {
        const api = typeof BdApi === 'undefined' ? null : BdApi;
        if (!api?.ReactUtils?.getInternalInstance) return;
        let fiber = api.ReactUtils.getInternalInstance(row);
        for (let i = 0; fiber && i < 20; i++, fiber = fiber.return) {
            const props = fiber.memoizedProps;
            if (!props?.message?.author || !props.channel || typeof props.compact !== 'boolean') continue;
            const providers = [];
            for (let parent = fiber.return, n = 0; parent && n < 100; parent = parent.return, n++) {
                if (parent.tag === 10) providers.push({type: parent.type, value: parent.memoizedProps.value});
            }
            this.nativeContext = {type: fiber.elementType || fiber.type, Record: props.message.constructor,
                User: props.message.author.constructor, compact: props.compact, providers};
            return;
        }
        if (!row.matches(CHAT)) return;
        // An empty chat has no message fiber to learn from after a restart.
        if (this.nativeModules === undefined) {
            const marker = 'Message must not be a thread starter message';
            const declarations = api.Webpack.getBySource?.(marker, {raw: true})?.declarations;
            const type = declarations && Object.values(declarations).find(value =>
                typeof value?.type === 'function' && String(value.type).includes(marker));
            const Record = api.Webpack.getModule?.(value => typeof value === 'function' &&
                typeof value.prototype?.getChannelId === 'function' && Object.hasOwn(value.prototype, 'isFirstMessageInForumPost'), {searchExports: true});
            const User = api.Webpack.getStore('UserStore')?.getCurrentUser?.()?.constructor;
            this.nativeModules = type && Record && User ? {type, Record, User} : null;
        }
        if (!this.nativeModules) return;
        const providers = [];
        for (let parent = api.ReactUtils.getInternalInstance(row), n = 0; parent && n < 100; parent = parent.return, n++) {
            if (parent.tag === 10) providers.push({type: parent.type, value: parent.memoizedProps.value});
        }
        const compact = !!api.Webpack.getStore('UserSettingsProtoStore')?.settings?.textAndImages?.messageDisplayCompact?.value;
        this.nativeContext = {...this.nativeModules, compact, providers};
    }

    renderNative(entry, _type, doc) {
        const context = this.nativeContext;
        const api = typeof BdApi === 'undefined' ? null : BdApi;
        if (!context || !api?.ReactDOM?.createRoot || !api.ReactDOM.flushSync) return null;
        const cached = this.nativeLayouts.get(entry);
        const allowMediaOnly = messageMedia(entry.message).length > 0;
        if (cached?.compact === context.compact) return restoreLayout(cached.layout, doc, allowMediaOnly);
        if (this.renderBudget <= 0) { this.scheduleChat(); return null; }
        this.renderBudget--;
        this.nativeLayouts.set(entry, {compact: context.compact, layout: null});
        let host, root;
        try {
            const channel = api.Webpack.getStore('ChannelStore')?.getChannel(entry.channelId);
            if (!channel || !entry.authorId) return null;
            const saved = entry.message ?? {};
            const author = api.Webpack.getStore('UserStore')?.getUser?.(entry.authorId) ??
                new context.User({...saved.author, id: entry.authorId, username: saved.author?.username ?? entry.author,
                    globalName: saved.author?.globalName ?? entry.author});
            const timestamp = new Date(saved.timestamp ?? Number((BigInt(entry.messageId) >> 22n) + 1420070400000n));
            const message = new context.Record({...saved, id: entry.messageId, channel_id: entry.channelId,
                content: entry.before, author, timestamp, editedTimestamp: null, type: saved.type ?? 0});
            host = doc.createElement('div');
            host.dataset.lmlChat = 'render';
            host.style.display = 'none';
            (doc.querySelector(CHAT)?.parentElement ?? doc.body).append(host);
            let element = api.React.createElement(context.type, {message, channel, compact: context.compact,
                id: `chat-messages-${entry.channelId}-${entry.messageId}`, groupId: entry.messageId, isLastItem: false});
            for (const provider of context.providers) element = api.React.createElement(provider.type, {value: provider.value}, element);
            class Boundary extends api.React.Component {
                state = {failed: false};
                static getDerivedStateFromError() { return {failed: true}; }
                componentDidCatch(error) { console.error('[Message Logger] Native Nachricht konnte nicht dargestellt werden', error); }
                render() { return this.state.failed ? null : this.props.children; }
            }
            root = api.ReactDOM.createRoot(host);
            api.ReactDOM.flushSync(() => root.render(api.React.createElement(Boundary, null, element)));
            const row = host.querySelector('li');
            const content = row?.querySelector(CONTENT);
            if (!row || (!content && !allowMediaOnly)) return null;
            row.dataset.userId = entry.authorId;
            api.Plugins?.get?.('Colorful Usernames')?.instance?.refresh?.(host);
            const layout = copyLayout(row, content);
            if (!layout) return null;
            this.nativeLayouts.set(entry, {compact: context.compact, layout});
            return restoreLayout(layout, doc, allowMediaOnly);
        } catch (error) {
            console.error('[Message Logger] Native Nachricht konnte nicht rekonstruiert werden', error);
            return null;
        } finally {
            try { if (root) api.ReactDOM.flushSync(() => root.unmount()); }
            finally { host?.remove(); }
        }
    }

    nativeVersion(entry, type, doc) {
        const media = messageMedia(entry.message);
        const row = restoreLayout(entry.layout, doc, !!media.length) ?? this.renderNative(entry, type, doc);
        if (!row) return null;
        this.restoreMedia(row, media);
        this.restoreReactions(row, entry.message?.reactions);
        row.dataset.lmlNative = type;
        if (type === 'deleted' && doc.defaultView.CSS?.supports('top', 'anchor(top)')) {
            // Paint above thumbnail covers and outside their clipping and stacking contexts.
            for (const node of row.querySelectorAll('[data-lml-media]')) {
                const anchor = `--lml-media-${++mediaFrameId}`;
                node.style.setProperty('anchor-name', anchor);
                node.setAttribute('data-lml-media-framed', '');
                const frame = doc.createElement('span');
                frame.setAttribute('data-lml-media-frame', '');
                frame.setAttribute('aria-hidden', 'true');
                frame.style.setProperty('position-anchor', anchor);
                row.append(frame);
            }
        }
        row.lmlEntry = entry;
        if (typeof entry.authorId === 'string' && /^\d+$/.test(entry.authorId)) row.dataset.userId = entry.authorId;
        return row;
    }

    restoreReactions(row, reactions) {
        const doc = row.ownerDocument;
        // The count survives sanitization even when Discord's emoji node does not.
        const counts = row.querySelectorAll(REACTION_COUNT);
        counts.forEach((count, index) => {
            const badge = count.closest('[class*="reactionInner_"]') ?? count.parentElement;
            const icon = badge.querySelector(EMOJI) ?? badge.querySelector('[role="img"]');
            const label = icon?.getAttribute('aria-label') || icon?.getAttribute('alt') || icon?.textContent;
            const named = label && Array.isArray(reactions) && reactions.find(item => item?.emoji?.name === label.replace(/^:|:$/g, ''));
            const emoji = named?.emoji ?? (counts.length === reactions?.length ? reactions[index]?.emoji : null);
            const name = emoji?.name || label || '';
            const unicode = typeof name === 'string' && name.length <= 64 && /\p{Emoji_Presentation}|\p{Extended_Pictographic}|\u20E3/u.test(name);
            const background = emojiBackground(icon?.style.backgroundImage);
            const source = icon?.getAttribute('src') || background?.slice(5, -2) ||
                (typeof emoji?.id === 'string' && /^\d{17,20}$/.test(emoji.id) ? `https://cdn.discordapp.com/emojis/${emoji.id}.webp?size=32` : null);
            if (!source && !unicode) return;
            const makeText = () => {
                const text = doc.createElement('span');
                text.className = 'lml-reaction-emoji';
                text.textContent = name;
                return text;
            };
            const visible = source ? doc.createElement('img') : makeText();
            if (source) {
                visible.className = 'lml-reaction-emoji';
                visible.alt = name;
                if (unicode) visible.addEventListener('error', () => visible.replaceWith(makeText()), {once: true});
                visible.src = source;
            }
            if (icon) icon.replaceWith(visible);
            else count.before(visible);
        });
    }

    openImage(image, preview, original = preview, width, height) {
        if (!mediaUrl(preview) || !mediaUrl(original)) return false;
        clearTimeout(this.imageOpenTimer);
        const api = typeof BdApi === 'undefined' ? null : BdApi;
        // Use the same lazy lightbox opener as Discord, so native zoom components and plugin hooks run.
        const animated = isGif(original) || isGif(preview);
        const item = {type: 'IMAGE', url: mediaUrl(image.currentSrc)?.href ?? preview, original,
            zoomThumbnailPlaceholder: image.currentSrc || preview, alt: image.alt,
            width: width || image.naturalWidth || image.width || undefined, height: height || image.naturalHeight || image.height || undefined,
            animated, srcIsAnimated: animated, trigger: 'CLICK'};
        const doc = image.ownerDocument;
        const viewer = '[class*="carouselModal_"], [class*="zoomedMediaFitWrapper_"]';
        const existing = new Set(doc.querySelectorAll(viewer));
        const verify = () => {
            this.imageOpenTimer = setTimeout(() => {
                if (image.isConnected && ![...doc.querySelectorAll(viewer)].some(node => !existing.has(node))) {
                    this.showImageDialog(image, original, item.url);
                }
            }, 900);
            return true;
        };
        try {
            const open = this.openMediaModal ??= api?.Webpack?.getBySource?.('numMediaItems:', 'hasMediaOptions:', 'shouldHideMediaOptions', {searchExports: true});
            if (typeof open === 'function') {
                if (open({location: 'LazyImageZoomable', startingIndex: 0, items: [item]}) !== false) return verify();
            }
        } catch { this.openMediaModal = null; }
        // ImageUtilities exposes another path to Discord's own viewer when its library is already loaded.
        const library = image.ownerDocument.defaultView.BDFDB_Global;
        if (library?.loaded) {
            try {
                const [, bdfdb] = library.PluginUtils.buildPlugin();
                const {ImageModal, ImageModalOuter} = bdfdb.LibraryComponents;
                const show = () => {
                    const component = bdfdb.LibraryComponents.ImageModal;
                    if (!component || typeof component === 'string') return this.showImageDialog(image, original, item.url);
                    bdfdb.LibraryModules.ModalUtils.openModal(({onClose}) => api.React.createElement('div', {
                        className: bdfdb.disCNS.modalcarouselmodal + bdfdb.disCNS.imagemodal + bdfdb.disCN.modal,
                        children: api.React.createElement(component, {onClose, location: 'LazyImageZoomable', transitionState: 0, items: [item]})
                    }), true);
                    return verify();
                };
                if (ImageModal && typeof ImageModal !== 'string') { show(); return true; }
                if (ImageModalOuter && this.session) {
                    const session = this.session;
                    bdfdb.ModuleUtils.lazyLoadModuleImports(ImageModalOuter).then(() => {
                        if (this.session === session && image.isConnected) show();
                    }).catch(() => {
                        if (this.session === session && image.isConnected) this.showImageDialog(image, original, item.url);
                    });
                    return true;
                }
            } catch { /* The optional library is not available. */ }
        }
        // A Discord update can move the private lightbox export. Keep the photo usable without it.
        return this.showImageDialog(image, original, item.url);
    }

    showImageDialog(image, original, preview) {
        if (!mediaUrl(original)) return false;
        clearTimeout(this.imageOpenTimer);
        const doc = image.ownerDocument;
        this.imageDialog?.close();
        const dialog = doc.createElement('dialog');
        dialog.setAttribute('data-lml-photo-dialog', '');
        dialog.setAttribute('aria-label', 'Bildansicht');
        const video = image.tagName === 'VIDEO';
        const full = doc.createElement(video ? 'video' : 'img');
        if (video) {
            full.poster = image.poster;
            full.controls = full.autoplay = full.loop = full.muted = full.playsInline = true;
        } else full.alt = image.alt;
        full.src = original;
        if (mediaUrl(preview) && original !== preview) full.addEventListener('error', () => { full.src = preview; }, {once: true});
        if (!video) full.addEventListener('click', event => {
            full.style.transformOrigin = `${event.offsetX}px ${event.offsetY}px`;
            full.toggleAttribute('data-zoomed');
        });
        const close = doc.createElement('button');
        close.type = 'button';
        close.textContent = 'Schließen';
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
        dialog.addEventListener('close', () => {
            dialog.remove();
            if (this.imageDialog === dialog) this.imageDialog = null;
        }, {once: true});
        dialog.append(full, close);
        doc.body.append(dialog);
        dialog.showModal();
        this.imageDialog = dialog;
        return true;
    }

    restoreMedia(row, media) {
        if (!row.querySelector('img[src], video') && !media.length) return;
        const doc = row.ownerDocument;
        const key = value => {
            const url = mediaUrl(value);
            // Discord generates different preview sizes and signatures for the same asset.
            return url && (/^\/(?:attachments|external)\//.test(url.pathname) ? url.pathname : url.href);
        };
        const present = new Map();
        const videos = new Map();
        const images = new Map();
        const api = typeof BdApi === 'undefined' ? null : BdApi;
        const settings = name => api?.Webpack?.getStore?.(name);
        const reducedMotion = !!settings('AccessibilityStore')?.prefersReducedMotion || doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const autoPlay = !reducedMotion && (settings('UserSettingsOverridesStore')?.getOverride?.('gifAutoPlay')?.value ??
            settings('AccessibilityStore')?.gifAutoPlay ?? settings('UserSettingsProtoStore')?.settings?.textAndImages?.gifAutoPlay?.value ?? true);
        for (const node of row.querySelectorAll('img[src], video')) {
            const source = node.getAttribute('src') ?? node.querySelector('source[src]')?.getAttribute('src');
            const id = key(source);
            if (!id) continue;
            const video = node.tagName === 'VIDEO';
            present.set(`${video}:${id}`, node);
            if (video) videos.set(node, false);
            if (video || /\/(?:attachments|external)\//.test(mediaUrl(source).pathname) || isGif(source) && node.closest('[class*="imageWrapper_"]')) {
                node.setAttribute('data-lml-media', '');
                if (!video) images.set(node, {preview: source, original: source});
            }
        }
        for (const {url, original = url, video = false, gif = false, poster, width, height, alt} of media) {
            const id = `${video}:${key(url)}`;
            const existing = present.get(id);
            if (existing) {
                existing.setAttribute('data-lml-media', '');
                if (gif) videos.set(existing, true);
                if (gif && poster && !existing.hasAttribute('poster')) existing.poster = poster;
                if (!video) images.set(existing, {preview: url, original, width, height});
                continue;
            }
            const node = doc.createElement(video ? 'video' : 'img');
            if (video) {
                if (poster) node.poster = poster;
                videos.set(node, gif);
            } else {
                node.alt = typeof alt === 'string' ? alt.slice(0, 1000) : isGif(url) ? 'GIF' : 'Bild';
                node.loading = 'lazy';
                images.set(node, {preview: url, original, width, height});
            }
            if (Number.isFinite(width) && width > 0) {
                node.width = Math.min(400, width);
                if (Number.isFinite(height) && height > 0) node.height = Math.min(400, node.width * height / width);
            }
            node.setAttribute('data-lml-media-fallback', '');
            node.setAttribute('data-lml-media', '');
            node.src = url;
            const placeholder = (gif && poster ? present.get(`false:${key(poster)}`) : null) ??
                ((gif || isGif(url)) ? row.querySelector('img[alt="GIF" i]:not([src])') : null) ??
                (video ? row.querySelector('video:not([src]):not(:has(source[src]))') : null);
            if (placeholder) {
                images.delete(placeholder);
                placeholder.replaceWith(node);
            }
            else {
                const body = row.querySelector('[data-lml-content]');
                if (body && body !== row) body.after(node);
                else (row.firstElementChild ?? row).append(node);
            }
            present.set(id, node);
        }
        const openers = new Map();
        for (const [image, {preview, original, width, height}] of images) {
            // Discord can put the clickable link beside the image, rather than wrapping it.
            const enclosingLink = image.closest('a');
            const wrapper = (enclosingLink ?? image).closest(MEDIA_WRAPPER);
            const anchor = enclosingLink ?? wrapper?.querySelector(':scope > a[class*="originalLink_"]');
            const control = anchor ?? image;
            const hitArea = wrapper ?? control;
            if (isGif(original) || isGif(preview)) {
                const animated = mediaUrl(isGif(preview) ? preview : original);
                if (animated.hostname === 'cdn.discordapp.com' && animated.pathname.startsWith('/attachments/')) animated.hostname = 'media.discordapp.net';
                animated.searchParams.set('format', 'webp');
                animated.searchParams.set('animated', 'true');
                const still = new URL(animated);
                still.searchParams.delete('animated');
                image.src = autoPlay ? animated.href : still.href;
                if (!autoPlay && !reducedMotion) {
                    const play = () => { image.src = animated.href; };
                    const pause = () => { image.src = still.href; };
                    hitArea.addEventListener('pointerenter', play);
                    hitArea.addEventListener('pointerleave', pause);
                    hitArea.addEventListener('focusin', play);
                    hitArea.addEventListener('focusout', pause);
                }
            }
            if (!anchor?.hasAttribute('href')) {
                control.tabIndex = 0;
                control.setAttribute('role', 'button');
            }
            const open = () => this.openImage(image, preview, original, width, height);
            openers.set(image, {control, open});
            control.addEventListener('keydown', event => {
                if (!event.defaultPrevented && !event.repeat && (event.key === ' ' || event.key === 'Enter' && !anchor?.hasAttribute('href')) && open()) event.preventDefault();
            });
        }
        for (const [video, gif] of videos) {
            video.controls = !gif;
            video.preload = 'none';
            if (!gif) continue;
            row.querySelector('img[alt="GIF" i]:not([src])')?.remove();
            for (let wrapper = video.parentElement; wrapper && wrapper !== row; wrapper = wrapper.parentElement) {
                if (wrapper.style.display === 'none') wrapper.style.removeProperty('display');
            }
            video.preload = autoPlay ? 'auto' : 'metadata';
            video.loop = video.muted = video.playsInline = true;
            video.defaultMuted = true;
            video.autoplay = autoPlay;
            video.setAttribute('data-lml-gif-preview', '');
            video.setAttribute('role', 'button');
            video.setAttribute('aria-label', 'GIF öffnen');
            video.tabIndex = 0;
            const play = () => video.play().catch(() => {});
            if (!reducedMotion) {
                video.addEventListener('pointerenter', play);
                video.addEventListener('pointerleave', () => { if (!autoPlay) video.pause(); });
            }
            const open = () => this.showImageDialog(video, video.currentSrc || video.src || video.querySelector('source[src]')?.src);
            openers.set(video, {control: video, open});
            video.addEventListener('keydown', event => {
                if (!event.repeat && (event.key === 'Enter' || event.key === ' ') && open()) event.preventDefault();
            });
        }
        if (!openers.size) return;
        // The native thumbnail can have sibling covers that receive the pointer instead of the media.
        row.addEventListener('click', event => {
            if (event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
            const target = event.target;
            if (target.closest?.('button, [class*="favorite" i]')) return;
            const link = target.closest?.('a');
            for (const [node, {control, open}] of openers) {
                if (!node.isConnected) continue;
                if (target !== node && !control.contains(target)) {
                    if (!event.detail || target.closest?.('video') ||
                        link && !link.matches('[class*="originalLink_"]')) continue;
                    const {left, top, right, bottom} = node.getBoundingClientRect();
                    if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) continue;
                }
                if (!open()) continue;
                event.preventDefault();
                event.stopPropagation();
                break;
            }
        }, true);
    }

    versionHistory(edits, doc) {
        const history = doc.createElement('div');
        history.dataset.lmlChat = 'edited';
        history.setAttribute('data-lml-rows', '');
        for (const entry of edits) {
            const version = this.nativeVersion(entry, 'edited', doc);
            if (version) history.append(version);
        }
        return history;
    }

    flush(notify = true) {
        clearTimeout(this.timer);
        this.timer = null;
        if (!this.pending.length) return this.lastWrite;
        const entries = this.pending.reverse().concat(this.entries).slice(0, LIMIT);
        this.pending = [];
        if (notify) this.setEntries(entries);
        else this.entries = entries;
        return this.persist(entries);
    }

    persist(entries) {
        if (!this.storage) return this.lastWrite;
        this.lastWrite = this.lastWrite.then(() => this.save(entries)).catch(error => this.reportStorageError(error));
        return this.lastWrite;
    }

    reportStorageError(error) {
        console.error(`[${ID}] Lokaler Speicher nicht verfügbar`, error);
        if (!this.storageWarning) {
            this.storageWarning = true;
            BdApi.UI.showToast('Message Logger: Lokaler Speicher nicht verfügbar.', {type: 'error'});
        }
    }

    subscribe = (notify) => {
        this.listeners.add(notify);
        return () => this.listeners.delete(notify);
    };
    snapshot = () => this.entries;

    getSettingsPanel() {
        const {React, UI} = BdApi;
        const h = React.createElement;
        return h('section', {className: 'local-message-logger', 'aria-label': 'Message Logger'},
            h('p', null, 'Nachrichten bleiben direkt in DMs und Server-Chats: gelöscht rot, frühere Fassungen grau über dem aktuellen Text. Bis zu 500 Änderungen werden lokal gespeichert. In diesem Client gelöschte Nachrichten bleiben entfernt, andere Löschungen werden auch bei eigenen Nachrichten erfasst. Eigene Bearbeitungen werden ignoriert. Löschungen über andere eigene Geräte sind nicht zuverlässig von Fremdlöschungen unterscheidbar. Nur während der Laufzeit empfangener Text kann erfasst werden.'),
            h('button', {type: 'button', onClick: () => {
                UI.showConfirmationModal('Lokalen Verlauf leeren?', 'Alle lokal gespeicherten Änderungen und deren Chat-Anzeigen werden gelöscht.', {
                    confirmText: 'Leeren', cancelText: 'Abbrechen', danger: true, onConfirm: () => {
                        clearTimeout(this.timer);
                        this.timer = null;
                        this.pending = [];
                        this.setEntries([]);
                        this.persist([]);
                    }
                });
            }}, 'Lokalen Verlauf leeren'));
    }
};
