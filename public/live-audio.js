// Live audio: hear the translation while it is being spoken, over LiveKit (WebRTC).
// It comes on top of the MP3s. When there is no live audio, isAudible() is false and
// the receiver page plays the MP3s as it would without this file.

const { ConnectionState, DisconnectReason, Room, RoomEvent } = LivekitClient; // from /vendor/livekit-client.js

const VOICE = 'kefas-voice'; // the participant that speaks; the others are receivers like us
const RETRY_DELAYS_MS = [2000, 5000, 10000];
const STABLE_MS = 60_000; // a connection that lasted this long earns new retries

// getToken()          asks Kefas for a LiveKit token; every new connection needs a new one.
// onAudible(audible)  is called when the voice becomes audible, or stops being so.
// onHeard(id)         is called for every message the receiver hears live.
export function createLiveAudio({ getToken, onAudible, onHeard }) {
  let room = null;
  let wanted = false;
  let audible = false;
  let voice = null; // the <audio> element that plays kefas-voice
  let speaking = null; // the id of the message it speaks now
  let switched = false; // a message started since we connected, so we listen to the voice
  let run = 0; // goes up when we leave, so an older connect() knows it is no longer wanted
  let attempt = 0;
  let connectedAt = 0;
  let retryTimer = null;

  // The voice stays muted until it starts on a message, so nobody comes in halfway.
  function update() {
    const connected = room?.state === ConnectionState.Connected;
    if (!connected) speaking = null;
    switched = connected && (switched || speaking !== null);

    const before = audible;
    audible = voice !== null && switched && room.canPlaybackAudio;
    if (voice) voice.muted = !audible;
    if (audible !== before) onAudible(audible);
    if (audible && speaking) onHeard(speaking);
  }

  // A new Room for every connection: one that was dropped while it was still
  // connecting never connects again.
  function createRoom() {
    const next = new Room();
    let element = null;
    speaking = null;
    switched = false;

    return next
      .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind !== 'audio' || participant.identity !== VOICE) return;
        element = track.attach();
        document.body.append(element);
        voice = element;
        update();
      })
      .on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        if (track.kind !== 'audio' || participant.identity !== VOICE) return;
        element?.remove(); // LiveKit has detached the track already, but leaves the element
        if (voice !== element) return;
        voice = null;
        speaking = null;
        switched = false;
        update();
      })
      .on(RoomEvent.DataReceived, (payload, participant, kind, topic) => {
        // The first packet can arrive before LiveKit knows its sender: participant is then
        // undefined. Only Kefas can send data here, a receiver's token does not allow it.
        if (topic !== 'live-audio' || (participant && participant.identity !== VOICE)) return;
        const packet = JSON.parse(new TextDecoder().decode(payload));
        speaking = packet.type === 'speaking' ? packet.channel_message_id : null;
        update();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, update)
      .on(RoomEvent.ConnectionStateChanged, update)
      .on(RoomEvent.Disconnected, reason => {
        if (next !== room || reason === DisconnectReason.CLIENT_INITIATED) return;
        if (connectedAt && Date.now() - connectedAt > STABLE_MS) attempt = 0;
        retry();
      });
  }

  async function connect() {
    // A receiver in the room makes Kefas speak there, so stay out while the page is hidden.
    if (!wanted || document.hidden) return;

    const mine = ++run;
    room?.disconnect();
    room = createRoom();
    connectedAt = 0;
    try {
      const { url, token } = await getToken();
      if (mine !== run) return;
      // An error of LiveKit can carry a 401 or 403 too, but then a new token helps.
      await room.connect(url, token).catch(() => {
        throw new Error('Could not connect to LiveKit.');
      });
      if (mine === run) connectedAt = Date.now();
    } catch (error) {
      if (mine !== run) return;
      // Refused (401, 403) or switched off for this organisation (404): the MP3s do the work.
      if ([401, 403, 404].includes(error.status)) stop();
      else retry(error.retryAfterMs);
    }
  }

  function retry(atLeast = 0) {
    if (!wanted || document.hidden || retryTimer || attempt >= RETRY_DELAYS_MS.length) return;
    // Slightly random, so a room full of receivers does not come back at the same moment.
    const delay = Math.max(atLeast, RETRY_DELAYS_MS[attempt++]) * (1 + Math.random() / 2);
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

  // A browser can refuse sound that does not follow a tap, for example after a
  // reconnect on iOS; the next tap tries again.
  function allowSound() {
    if (room && !room.canPlaybackAudio) room.startAudio().catch(() => {});
  }

  // Call this from a click handler the first time, so the browser allows sound.
  function start() {
    if (wanted) return;
    wanted = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('click', allowSound);
    connect();
    room?.startAudio().catch(() => {}); // still inside the click
  }

  function stop() {
    wanted = false;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('click', allowSound);
    leave();
  }

  // Mute the voice until it starts on its next message, for when an MP3 plays by hand.
  function hush() {
    speaking = null;
    switched = false;
    update();
  }

  return { start, stop, hush, isAudible: () => audible };
}
