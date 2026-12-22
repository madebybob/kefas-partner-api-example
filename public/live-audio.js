// Live audio: hear the translation while it is being spoken, over LiveKit (WebRTC).
// It comes on top of the MP3s. When there is no live audio, isAudible() is false and
// the receiver page plays the MP3s as it would without this file.

const { DisconnectReason, Room, RoomEvent } = LivekitClient; // from /vendor/livekit-client.js

const VOICE = 'kefas-voice'; // the participant that speaks; the others are receivers like us
const RETRY_DELAYS_MS = [2000, 5000, 10000];

// getToken()   asks Kefas for a LiveKit token; every new connection needs a new one.
// onHeard(id)  is called for every message the receiver hears live.
// onChange()   is called when the voice becomes audible or stops being so.
export function createLiveAudio({ getToken, onHeard, onChange }) {
  let room = null;
  let wanted = false;
  let muted = false;
  let voice = null; // the audio track of kefas-voice, while it is in the room
  let voiceElement = null; // the <audio> element that plays it
  let run = 0; // goes up when we leave, so an older connect() knows it is no longer wanted
  let attempt = 0;
  let retryTimer = null;

  // A new Room for every connection: one that was dropped while it was still
  // connecting never connects again.
  function createRoom() {
    const next = new Room();
    next
      .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind !== 'audio' || participant.identity !== VOICE) return;
        voice = track;
        voiceElement = track.attach();
        document.body.append(voiceElement);
        applyMute();
        onChange();
      })
      .on(RoomEvent.TrackUnsubscribed, track => {
        if (track !== voice) return;
        voice = null;
        voiceElement.remove(); // LiveKit detached the track already, but leaves the element
        onChange();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => onChange())
      .on(RoomEvent.DataReceived, (payload, participant, kind, topic) => {
        if (topic !== 'live-audio' || participant?.identity !== VOICE) return;
        const packet = JSON.parse(new TextDecoder().decode(payload));
        if (packet.type === 'speaking' && isAudible()) onHeard(packet.channel_message_id);
      })
      .on(RoomEvent.Disconnected, reason => {
        if (next === room && reason !== DisconnectReason.CLIENT_INITIATED) retry();
      });
    return next;
  }

  // Without a track, muted under an MP3 or blocked by the browser, the receiver hears nothing live.
  function isAudible() {
    return voice !== null && !muted && room.canPlaybackAudio;
  }

  function applyMute() {
    if (voice) voiceElement.muted = muted;
  }

  async function connect() {
    // A receiver in the room makes Kefas speak there, so stay out while the page is hidden.
    if (!wanted || document.hidden) return;

    const mine = ++run;
    room?.disconnect();
    room = createRoom();
    try {
      const { url, token } = await getToken();
      if (mine !== run) return;
      await room.connect(url, token);
      if (mine === run) attempt = 0;
    } catch (error) {
      if (mine !== run) return;
      // Refused (401, 403) or switched off for this organisation (404): the MP3s do the work.
      if ([401, 403, 404].includes(error.status)) stop();
      else retry();
    }
  }

  function retry() {
    if (!wanted || document.hidden || retryTimer || attempt >= RETRY_DELAYS_MS.length) return;
    // Slightly random, so a room full of receivers does not come back at the same moment.
    const delay = RETRY_DELAYS_MS[attempt++] * (1 + Math.random() / 2);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  }

  function leave() {
    run++;
    attempt = 0;
    clearTimeout(retryTimer);
    retryTimer = null;
    room?.disconnect();
  }

  function onVisibilityChange() {
    if (document.hidden) leave();
    else connect();
  }

  // Call this from a click handler the first time, so the browser allows sound.
  function start() {
    if (wanted) return;
    wanted = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
    connect();
    room?.startAudio().catch(() => {}); // still inside the click
  }

  function stop() {
    wanted = false;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    leave();
  }

  function setMuted(value) {
    muted = value;
    applyMute();
    onChange();
  }

  return { start, stop, setMuted, isAudible };
}
