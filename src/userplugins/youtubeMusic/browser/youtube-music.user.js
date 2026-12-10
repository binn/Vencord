// ==UserScript==
// @name         YouTube Music to Discord (Vencord YoutubeMusic plugin)
// @description  Reports the playing track to the YoutubeMusic Vencord plugin running in Discord on this PC
// @match        https://music.youtube.com/*
// @grant        none
// ==/UserScript==

// Must match PORT in the plugin's native.ts
const ENDPOINT = "http://127.0.0.1:8498/";

function report() {
    const video = document.querySelector("video");
    const meta = navigator.mediaSession.metadata;
    if (!video || !meta) return;

    const videoId = document.querySelector("#movie_player")?.getVideoData?.().video_id;

    fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            title: meta.title,
            artist: meta.artist,
            album: meta.album,
            artwork: meta.artwork.at(-1)?.src,
            url: videoId && `https://music.youtube.com/watch?v=${videoId}`,
            duration: video.duration,
            position: video.currentTime,
            paused: video.paused
        })
        // Discord isn't running or the plugin is off
    }).catch(() => { });
}

setInterval(report, 2000);
document.addEventListener("play", report, true);
document.addEventListener("pause", report, true);
document.addEventListener("seeked", report, true);
