export class MotionBrainClient
{
    baseUrl;
    session;
    socket;
    handlers = new Map();
    retry = 0;
    stopped = true;
    timer;
    heartbeat;
    lastPong = 0;
    clockEnabled = false;
    pendingPings = new Map();
    clockSamples = [];

    enableClockEstimation(enabled = true)
    {
        this.clockEnabled = enabled;
        this.pendingPings.clear();
        this.clockSamples = [];
    }

    getClockEstimate()
    {
        if (this.clockSamples.length < 3) return null;

        return {
            ...[...this.clockSamples].sort((a, b) => a.rttMs - b.rttMs)[0],
            samples: this.clockSamples.length,
            assumption: 'Approximately symmetric path; not a measured one-way delay.'
        };
    }
    
    constructor(baseUrl)
    {
        this.baseUrl = baseUrl;
        this.baseUrl = baseUrl.replace(/\/$/, '');
    }

    async createSession(options)
    {
        const res = await fetch(this.baseUrl + '/api/v1/sessions',
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options), signal: AbortSignal.timeout(10000) });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error?.message ?? 'Session creation failed');

        this.session = result.data;
        return this.session;
    }

    connect()
    {
        if (!this.session) throw new Error('Create a session first');
        if (this.socket && this.socket.readyState < 2) return;

        clearTimeout(this.timer);
        this.stopped = false;
        this.open();
    }

    open()
    {
        if (this.stopped || !this.session) return;

        if (Date.now() >= Date.parse(this.session.expiresAt) || this.retry >= 10)
        {
            this.emit('error', { message: 'Session expired or reconnection limit reached. Create a new session.' });
            return;
        }

        const s = this.session, start = performance.now(), socket = this.socket = new WebSocket(s.websocketUrl);
        socket.onopen = () => { this.emit('status', { type: 'connection_timing', establishmentMs: performance.now() - start });
        socket.send(JSON.stringify({ type: 'auth', protocolVersion: '1.0', role: 'host', sessionId: s.sessionId, token: s.hostToken })); };

        socket.onmessage = e =>
        {
            let p;
            try { p = JSON.parse(e.data); }
            catch { return; }

            if (p.type === 'auth_ok')
            {
                this.retry = 0;
                this.lastPong = performance.now();
                clearInterval(this.heartbeat);
                this.heartbeat = setInterval(() =>
                {
                    if (performance.now() - this.lastPong > 35000)
                    {
                        socket.close();
                        return;
                    }

                    const mono = performance.now(), nonce = String(mono);
                    if (this.clockEnabled)
                    {
                        if (this.pendingPings.size >= 16) this.pendingPings.delete(this.pendingPings.keys().next().value);
                        this.pendingPings.set(nonce, { wall: Date.now(), mono });
                    }

                    this.send({ type: 'ping', timestamp: mono, nonce });
                }, 10000);
            }

            if (p.type === 'pong')
            {
                this.lastPong = performance.now();
                const ping = this.pendingPings.get(p.nonce);
                if (ping && Number.isFinite(p.serverTime))
                {
                    const rttMs = performance.now() - ping.mono, wall = Date.now();
                    this.pendingPings.delete(p.nonce);
                    if (Math.abs(wall - ping.wall - rttMs) < 100)
                    {
                        this.clockSamples.push({ offsetMs: p.serverTime - (ping.wall + wall) / 2, uncertaintyMs: rttMs / 2 + 1, rttMs });
                        if (this.clockSamples.length > 16) this.clockSamples.shift();
                    }
                }
                this.emit('status', { type: 'rtt', rttMs: performance.now() - p.timestamp, serverTime: p.serverTime });
            }

            if (p.type === 'auth_error' || p.type === 'session_closed')
            {
                this.stopped = true;
                this.emit('error', p);
            }

            this.emit(p.type, p);
            if (['session_state', 'auth_ok', 'controller_status', 'session_closed'].includes(p.type)) this.emit('status', p);
        };

        socket.onerror = () => this.emit('error', { message: 'WebSocket connection error' });

        socket.onclose = e =>
        {
            if (this.socket !== socket) return;

            clearInterval(this.heartbeat);
            this.emit('status', { type: 'disconnected', code: e.code });
            if ([4001, 4003, 1008].includes(e.code)) this.stopped = true;
            if (!this.stopped) this.timer = setTimeout(() => this.open(), Math.min(15000, 500 * 2 ** this.retry++) * (.75 + Math.random() * .5));
        };
    }

    on(type, fn)
    {
        const set = this.handlers.get(type) ?? new Set();
        set.add(fn);
        this.handlers.set(type, set);
        return () => set.delete(fn);
    }

    emit(type, p)
    {
        for (const fn of this.handlers.get(type) ?? []) fn(p);
    }
    onControllerConnected(fn)
    {
        const a = this.on('controller_connected', fn), b = this.on('controller_reconnected', fn);
        return () => { a(); b(); };
    }

    onControllerDisconnected(fn)
    {
        return this.on('controller_disconnected', fn);
    }

    onMotion(fn)
    {
        return this.on('motion', fn);
    }

    onButton(fn)
    {
        return this.on('button', fn);
    }

    onGesture(fn)
    {
        return this.on('gesture', fn);
    }

    onStatus(fn)
    {
        return this.on('status', fn);
    }

    onError(fn)
    {
        return this.on('error', fn);
    }

    send(packet)
    {
        if (this.socket?.readyState === WebSocket.OPEN && this.socket.bufferedAmount < 32768) this.socket.send(JSON.stringify(packet));
    }

    sendFeedback(event, intensity = .5)
    {
        this.send({ type: 'game_feedback', event, intensity });
    }

    requestCalibration()
    { 
        this.send({ type: 'calibration', requested: true });
    }

    getPairingCode()
    {
        return this.session?.pairingCode;
    }

    getControllerUrl()
    {
        return this.session?.controllerUrl;
    }

    disconnect()
    {
        this.stopped = true;
        clearTimeout(this.timer);
        clearInterval(this.heartbeat);
        this.pendingPings.clear();
        this.socket?.close(1000, 'Client disconnected');
    }
    
    async closeSession()
    {
        this.disconnect();
        if (!this.session) return;

        const response = await fetch(`${this.baseUrl}/api/v1/sessions/${this.session.sessionId}/close`,
            { method: 'POST', headers: { Authorization: `Bearer ${this.session.hostToken}` }, signal: AbortSignal.timeout(10000) });
        if (!response.ok && response.status !== 410) throw new Error('Session close failed');

        this.session = undefined;
    }
}