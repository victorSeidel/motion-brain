export interface SessionInfo {
    sessionId: string;
    pairingCode: string;
    hostToken: string;
    controllerUrl: string;
    websocketUrl: string;
    expiresAt: string;
    protocolVersion: string;
}
export interface SessionOptions {
    gameId: string;
    gameName: string;
    protocolVersion?: "1.0";
    maxControllers?: number;
    controllerType?: string;
    metadata?: Record<string, unknown>;
}
export declare class MotionBrainClient {
    baseUrl: string;
    session?: SessionInfo;
    socket?: WebSocket;
    private handlers;
    private retry;
    private stopped;
    private timer?;
    private heartbeat?;
    private lastPong;
    private clockEnabled;
    private pendingPings;
    private clockSamples;
    enableClockEstimation(enabled?: boolean): void;
    getClockEstimate(): {
        samples: number;
        assumption: string;
        offsetMs: number;
        uncertaintyMs: number;
        rttMs: number;
    } | null;
    constructor(baseUrl: string);
    createSession(options: SessionOptions): Promise<SessionInfo>;
    connect(): void;
    private open;
    on(type: string, fn: (packet: any) => void): () => boolean;
    private emit;
    onControllerConnected(fn: (p: any) => void): () => void;
    onControllerDisconnected(fn: (p: any) => void): () => boolean;
    onMotion(fn: (p: any) => void): () => boolean;
    onButton(fn: (p: any) => void): () => boolean;
    onGesture(fn: (p: any) => void): () => boolean;
    onStatus(fn: (p: any) => void): () => boolean;
    onError(fn: (p: any) => void): () => boolean;
    send(packet: unknown): void;
    sendFeedback(event: string, intensity?: number): void;
    requestCalibration(): void;
    getPairingCode(): string | undefined;
    getControllerUrl(): string | undefined;
    disconnect(): void;
    closeSession(): Promise<void>;
}
