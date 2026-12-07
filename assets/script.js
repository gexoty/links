const USER_ID = "620895564715786240";
const LANYARD_SOCKET_URL = "wss://lanyard.hfox.app/socket";

let mainPageHTML = null;
let pageDataPromise = null;
let progressInterval = null;
let lanyardSocket = null;
let heartbeatInterval = null;
let reconnectTimeout = null;
let reconnectAttempts = 0;
let lastPresence = null;
let presenceSignature = null;
let presenceRenderTimeout = null;
let activeRoute = "home";
let routeTransitionToken = 0;

function getLanyardAssetUrl(appId, assetId) {
    if (!assetId) return null;
    if (assetId.startsWith("mp:external/")) {
        if (assetId.includes("https/")) {
            return `https://${assetId.split("https/")[1]}`;
        }
        return `https://media.discordapp.net/${assetId.replace("mp:external/", "")}`;
    }
    return `https://cdn.discordapp.com/app-assets/${appId}/${assetId}.png`;
}

function formatTime(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "0:00";
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
}

function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function renderStorage(storageData = []) {
    const rows = storageData.map((storage) => `
        <div class="storage-sub">
            <span>${escapeHtml(storage.title)}</span>
            <div>${escapeHtml(storage.desc)}</div>
        </div>`).join("");
    return `<div class="storage-list">${rows}</div>`;
}

function loadPageData() {
    if (!pageDataPromise) {
        pageDataPromise = fetch("assets/data.json").then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.json();
        });
    }
    return pageDataPromise;
}

function renderSetupPage(pageData) {
    const sections = pageData.sections.map((section, sectionIndex) => {
        const items = section.items.map((item) => `
            <article class="setup-card ${item.type === "wide" ? "wide" : ""}">
                <div class="setup-label"><i class="fa-solid ${escapeHtml(item.icon)}" aria-hidden="true"></i>${escapeHtml(item.label)}</div>
                <div class="setup-value">
                    ${escapeHtml(item.val || "")}
                    ${item.small ? `<small>${escapeHtml(item.small)}</small>` : ""}
                    ${item.isStorage ? renderStorage(item.storage) : ""}
                </div>
            </article>`).join("");

        return `
            <section class="setup-section">
                <div class="section-heading">
                    <div><span class="meta">0${sectionIndex + 1} / hardware</span><h2>${escapeHtml(section.sectionTitle)}</h2></div>
                </div>
                <div class="setup-grid">${items}</div>
            </section>`;
    }).join("");

    return `
        <header class="route-header">
            <div class="route-toolbar">
                <a href="#home" class="back-button"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>Вернуться на главную</span></a>
                <span class="meta">/#pc</span>
            </div>
            <nav class="breadcrumb" aria-label="Хлебные крошки">
                <a href="#home">~/home</a><span class="separator">/</span><span class="current">pc</span>
            </nav>
            <span class="eyebrow">system.specification</span>
            <h1 class="route-title">${escapeHtml(pageData.title)}</h1>
            <p class="route-subtitle">${escapeHtml(pageData.subtitle)}</p>
        </header>
        ${sections}`;
}

function waitForTransition(duration) {
    return new Promise((resolve) => setTimeout(resolve, duration));
}

async function swapRouteContent(container, html, token) {
    container.classList.add("route-switching");
    container.setAttribute("aria-busy", "true");
    await waitForTransition(180);
    if (token !== routeTransitionToken) return false;

    container.innerHTML = html;
    window.scrollTo({ top: 0, behavior: "auto" });
    void container.offsetWidth;
    container.classList.remove("route-switching");
    container.removeAttribute("aria-busy");
    return true;
}

async function renderRoute() {
    const container = document.getElementById("page-content");
    const route = window.location.hash.slice(1).toLowerCase();
    const nextRoute = !route || route === "home" ? "home" : route;
    const token = ++routeTransitionToken;

    if (nextRoute === "home") {
        if (activeRoute !== "home") {
            const swapped = await swapRouteContent(container, mainPageHTML, token);
            if (!swapped) return;
        }
        activeRoute = "home";
        document.title = "Gexoty";
        if (lastPresence) renderPresence(lastPresence);
        return;
    }

    if (nextRoute !== "pc") {
        window.location.hash = "home";
        return;
    }

    document.title = "Мой Setup — Gexoty";

    try {
        const data = await loadPageData();
        if (token !== routeTransitionToken || window.location.hash.slice(1).toLowerCase() !== "pc") return;
        if (!data.pc) throw new Error("Раздел pc отсутствует");
        const swapped = await swapRouteContent(container, renderSetupPage(data.pc), token);
        if (swapped) activeRoute = "pc";
    } catch (error) {
        console.error("Ошибка загрузки страницы:", error);
        await swapRouteContent(container, '<div class="route-error">Не удалось загрузить конфигурацию.</div>', token);
    }
}

function getDiscordElements() {
    return {
        dot: document.getElementById("discord-status"),
        text: document.getElementById("status-text"),
        image: document.getElementById("card-image"),
        details: document.getElementById("card-details"),
        state: document.getElementById("card-state"),
        progressWrap: document.getElementById("card-progress-wrap"),
        progressFill: document.getElementById("card-progress-fill"),
        progressCurrent: document.getElementById("progress-current"),
        progressTotal: document.getElementById("progress-total"),
        equalizer: document.getElementById("card-equalizer")
    };
}

function resetDiscordCard(elements, avatarUrl) {
    if (progressInterval) clearInterval(progressInterval);
    progressInterval = null;

    if (elements.image) {
        elements.image.classList.add("hidden");
        elements.image.dataset.avatar = avatarUrl;
        elements.image.onerror = function handleImageError() {
            this.src = this.dataset.avatar;
            this.onerror = null;
        };
    }
    [elements.details, elements.state, elements.progressWrap, elements.equalizer].forEach((element) => element?.classList.add("hidden"));
    elements.progressTotal?.classList.remove("hidden");
    if (elements.progressFill) elements.progressFill.style.width = "0%";
}

function applyPresence(data) {
    if (!data?.discord_user) return;

    const elements = getDiscordElements();
    if (!elements.text) return;

    const user = data.discord_user;
    const avatarUrl = user.avatar
        ? `https://lanyard.hfox.app/${user.id}.webp`
        : "https://cdn.discordapp.com/embed/avatars/0.png";
    const statusColors = { online: "#43b581", idle: "#faa61a", dnd: "#f04747", offline: "#747f8d" };
    const statusNames = { online: "Онлайн", idle: "АФК", dnd: "Не беспокоить", offline: "Оффлайн" };
    const status = data.discord_status || "offline";
    const activities = data.activities || [];
    const gameActivity = activities.find((activity) => activity.type === 0);
    const musicActivity = data.listening_to_spotify ? data.spotify : activities.find((activity) => activity.type === 2);
    const customStatus = activities.find((activity) => activity.type === 4);

    resetDiscordCard(elements, avatarUrl);
    if (elements.dot) elements.dot.style.backgroundColor = statusColors[status] || statusColors.offline;
    elements.text.textContent = statusNames[status] || "Оффлайн";

    if (gameActivity) {
        elements.text.textContent = "Играет";
        elements.details.textContent = gameActivity.name;
        elements.details.classList.remove("hidden");

        if (gameActivity.details || gameActivity.state) {
            elements.state.textContent = gameActivity.details || gameActivity.state;
            elements.state.classList.remove("hidden");
        }

        const assetUrl = gameActivity.assets?.large_image
            ? getLanyardAssetUrl(gameActivity.application_id, gameActivity.assets.large_image)
            : avatarUrl;
        elements.image.src = assetUrl || avatarUrl;
        elements.image.classList.remove("hidden");

        if (gameActivity.timestamps?.start) {
            elements.progressWrap.classList.remove("hidden");
            elements.progressTotal.classList.add("hidden");
            const updateTimer = () => {
                elements.progressCurrent.textContent = `прошло: ${formatTime(Date.now() - gameActivity.timestamps.start)}`;
                elements.progressFill.style.width = "100%";
            };
            updateTimer();
            progressInterval = setInterval(updateTimer, 1000);
        }
        return;
    }

    if (musicActivity) {
        elements.text.textContent = "Слушает музыку";
        elements.details.classList.remove("hidden");
        elements.state.classList.remove("hidden");
        elements.equalizer.classList.remove("hidden");

        let trackName = musicActivity.details || "Трек";
        let artistName = musicActivity.state || "Исполнитель";
        let imageUrl = musicActivity.assets?.large_image
            ? getLanyardAssetUrl(musicActivity.application_id, musicActivity.assets.large_image)
            : null;
        let startTime = musicActivity.timestamps?.start;
        let endTime = musicActivity.timestamps?.end;

        if (data.listening_to_spotify) {
            trackName = musicActivity.title;
            artistName = musicActivity.artist;
            imageUrl = musicActivity.album_art_url;
            startTime = musicActivity.timestamps?.start;
            endTime = musicActivity.timestamps?.end;
        }

        elements.details.textContent = trackName;
        elements.state.textContent = artistName;
        elements.image.src = imageUrl || avatarUrl;
        elements.image.classList.remove("hidden");

        if (startTime && endTime) {
            const totalDuration = endTime - startTime;
            elements.progressWrap.classList.remove("hidden");
            elements.progressTotal.textContent = formatTime(totalDuration);
            const updateProgress = () => {
                const current = Math.min(Math.max(Date.now() - startTime, 0), totalDuration);
                elements.progressCurrent.textContent = formatTime(current);
                elements.progressFill.style.width = `${(current / totalDuration) * 100}%`;
                if (current >= totalDuration && progressInterval) {
                    clearInterval(progressInterval);
                    progressInterval = null;
                }
            };
            updateProgress();
            progressInterval = setInterval(updateProgress, 1000);
        }
        return;
    }

    elements.image.src = customStatus?.emoji?.id
        ? `https://cdn.discordapp.com/emojis/${customStatus.emoji.id}.png`
        : avatarUrl;
    elements.image.classList.remove("hidden");
    elements.details.textContent = customStatus?.state || statusNames[status] || "Оффлайн";
    elements.details.classList.remove("hidden");
}

function getPresenceSignature(data) {
    const activity = data?.activities?.find((item) => item.type === 0)
        || (data?.listening_to_spotify ? data.spotify : data?.activities?.find((item) => item.type === 2))
        || data?.activities?.find((item) => item.type === 4);
    return [
        data?.discord_status,
        activity?.id,
        activity?.name,
        activity?.title,
        activity?.details,
        activity?.state,
        activity?.timestamps?.start
    ].join("|");
}

function renderPresence(data) {
    if (!data?.discord_user) return;
    lastPresence = data;

    const card = document.getElementById("discord-card");
    if (!card) return;

    const nextSignature = getPresenceSignature(data);
    const hasRenderedContent = Boolean(document.getElementById("card-details")?.textContent);
    const shouldCrossfade = hasRenderedContent && presenceSignature !== null && presenceSignature !== nextSignature;
    presenceSignature = nextSignature;

    if (presenceRenderTimeout) clearTimeout(presenceRenderTimeout);

    if (!shouldCrossfade) {
        applyPresence(data);
        return;
    }

    card.classList.add("presence-updating");
    presenceRenderTimeout = setTimeout(() => {
        applyPresence(data);
        requestAnimationFrame(() => card.classList.remove("presence-updating"));
        presenceRenderTimeout = null;
    }, 180);
}

function setConnectionState(text) {
    const statusText = document.getElementById("status-text");
    if (statusText && !lastPresence) statusText.textContent = text;
}

function stopHeartbeat() {
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = null;
}

function scheduleReconnect() {
    if (reconnectTimeout) return;
    const delay = Math.min(1000 * (2 ** reconnectAttempts), 30000);
    reconnectAttempts += 1;
    reconnectTimeout = setTimeout(() => {
        reconnectTimeout = null;
        connectLanyard();
    }, delay);
}

function connectLanyard() {
    if (lanyardSocket && [WebSocket.OPEN, WebSocket.CONNECTING].includes(lanyardSocket.readyState)) return;

    setConnectionState("Подключение...");
    lanyardSocket = new WebSocket(LANYARD_SOCKET_URL);

    lanyardSocket.addEventListener("open", () => {
        reconnectAttempts = 0;
    });

    lanyardSocket.addEventListener("message", (event) => {
        let packet;
        try {
            packet = JSON.parse(event.data);
        } catch (error) {
            console.error("Lanyard WebSocket: некорректный пакет", error);
            return;
        }

        if (packet.op === 1) {
            stopHeartbeat();
            const heartbeatMs = packet.d?.heartbeat_interval || 30000;
            lanyardSocket.send(JSON.stringify({ op: 2, d: { subscribe_to_id: USER_ID } }));
            heartbeatInterval = setInterval(() => {
                if (lanyardSocket?.readyState === WebSocket.OPEN) {
                    lanyardSocket.send(JSON.stringify({ op: 3 }));
                }
            }, heartbeatMs);
            return;
        }

        if (packet.op === 0 && (packet.t === "INIT_STATE" || packet.t === "PRESENCE_UPDATE")) {
            renderPresence(packet.d);
        }
    });

    lanyardSocket.addEventListener("close", () => {
        stopHeartbeat();
        setConnectionState("Переподключение...");
        scheduleReconnect();
    });

    lanyardSocket.addEventListener("error", () => {
        lanyardSocket.close();
    });
}

function updateFooterInfo() {
    const now = new Date();
    const year = document.getElementById("current-year");
    const time = document.getElementById("local-time");
    if (year) year.textContent = now.getFullYear();
    if (time) time.textContent = now.toLocaleTimeString("ru-RU", {
        timeZone: "Europe/Moscow",
        hour: "2-digit",
        minute: "2-digit"
    });
}

document.addEventListener("DOMContentLoaded", () => {
    mainPageHTML = document.getElementById("page-content").innerHTML;
    window.addEventListener("hashchange", renderRoute);
    renderRoute();
    connectLanyard();
    updateFooterInfo();
    setInterval(updateFooterInfo, 1000);
});
