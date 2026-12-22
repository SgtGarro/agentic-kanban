"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BoardSnapshotDTO,
  BoardSSEEvent,
  ProjectDTO,
  TaskDTO,
} from "@/types/kanban";

export type SSEConnectionStatus = "connecting" | "connected" | "reconnecting";

export interface UseBoardSSEResult {
  projects: ProjectDTO[];
  activeProjectId: string | null;
  setActiveProjectId: (projectId: string) => void;
  snapshot: BoardSnapshotDTO | null;
  loading: boolean;
  error: string | null;
  connectionStatus: SSEConnectionStatus;
  lastEventAt: string | null;
  selectedTaskId: string | null;
  selectedTask: TaskDTO | null;
  setSelectedTaskId: (taskId: string | null) => void;
  refreshBoard: (opts?: { silent?: boolean; projectId?: string }) => Promise<void>;
  refreshProjects: () => Promise<ProjectDTO[]>;
  optimisticUpdateTasks: (updater: (prev: TaskDTO[]) => TaskDTO[]) => void;
}

const DEBOUNCE_MS = 120;

export function useBoardSSE(): UseBoardSSEResult {
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [activeProjectId, setActiveProjectIdState] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<BoardSnapshotDTO | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<SSEConnectionStatus>("connecting");
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const activeProjectIdRef = useRef<string | null>(null);
  const selectedTaskIdRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchSeqRef = useRef<number>(0);

  activeProjectIdRef.current = activeProjectId;
  selectedTaskIdRef.current = selectedTaskId;

  const refreshProjects = useCallback(async (): Promise<ProjectDTO[]> => {
    try {
      const res = await fetch("/api/projects", { cache: "no-store" });
      if (!res.ok) return [];
      const data = (await res.json()) as { projects?: ProjectDTO[] };
      const list = data.projects ?? [];
      setProjects(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const refreshBoard = useCallback(
    async (opts?: { silent?: boolean; projectId?: string }) => {
      const seq = ++fetchSeqRef.current;
      const targetProjectId = opts?.projectId ?? activeProjectIdRef.current;

      if (!opts?.silent) {
        setLoading(true);
      }

      try {
        const params = new URLSearchParams({ eventLimit: "80" });
        if (targetProjectId) {
          params.set("projectId", targetProjectId);
        }

        const res = await fetch(`/api/board?${params.toString()}`, {
          cache: "no-store",
        });

        if (!res.ok) {
          throw new Error(`No se pudo cargar el tablero (HTTP ${res.status})`);
        }

        const data = (await res.json()) as BoardSnapshotDTO;
        if (seq !== fetchSeqRef.current) return;

        setSnapshot(data);
        setError(null);

        if (!activeProjectIdRef.current && data.project?.id) {
          setActiveProjectIdState(data.project.id);
        }

        // Keep selectedTask synced; close drawer only if task was deleted
        if (
          selectedTaskIdRef.current &&
          !data.tasks.some((t) => t.id === selectedTaskIdRef.current)
        ) {
          setSelectedTaskId(null);
        }
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        const message =
          err instanceof Error
            ? err.message
            : "Error al conectar con la API del tablero.";
        setError(message);
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  const scheduleDebouncedRefresh = useCallback(
    (includeProjects = false) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void refreshBoard({ silent: true });
        if (includeProjects) {
          void refreshProjects();
        }
      }, DEBOUNCE_MS);
    },
    [refreshBoard, refreshProjects]
  );

  const setActiveProjectId = useCallback(
    (projectId: string) => {
      setActiveProjectIdState(projectId);
      setSelectedTaskId(null);
      void refreshBoard({ silent: false, projectId });
    },
    [refreshBoard]
  );

  // Initial load of projects and default board
  useEffect(() => {
    let mounted = true;
    (async () => {
      const list = await refreshProjects();
      if (!mounted) return;
      const initialId = list[0]?.id;
      if (initialId) {
        setActiveProjectIdState(initialId);
      }
      await refreshBoard({ silent: false, projectId: initialId });
    })();

    return () => {
      mounted = false;
    };
  }, [refreshBoard, refreshProjects]);

  // SSE subscription tied to the active project
  useEffect(() => {
    const query = activeProjectId
      ? `?projectId=${encodeURIComponent(activeProjectId)}`
      : "";
    const url = `/api/events/stream${query}`;

    setConnectionStatus("connecting");
    const eventSource = new EventSource(url);
    let hasConnectedOnce = false;

    eventSource.onopen = () => {
      setConnectionStatus("connected");
      if (hasConnectedOnce) {
        // Re-sync after a reconnection so nothing was missed
        scheduleDebouncedRefresh(true);
      }
      hasConnectedOnce = true;
    };

    eventSource.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as BoardSSEEvent;
        if (parsed.type === "connected") {
          setConnectionStatus("connected");
          return;
        }

        setLastEventAt(parsed.timestamp ?? new Date().toISOString());

        if (parsed.type === "project:created") {
          scheduleDebouncedRefresh(true);
          return;
        }

        if (
          parsed.type.startsWith("task:") ||
          parsed.type.startsWith("tasks:") ||
          parsed.type.startsWith("agent:") ||
          parsed.type.startsWith("board:")
        ) {
          scheduleDebouncedRefresh(false);
        }
      } catch {
        // Ignore non-JSON comments or malformed packets
      }
    };

    eventSource.onerror = () => {
      setConnectionStatus("reconnecting");
    };

    return () => {
      eventSource.close();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [activeProjectId, scheduleDebouncedRefresh]);

  const optimisticUpdateTasks = useCallback(
    (updater: (prev: TaskDTO[]) => TaskDTO[]) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          tasks: updater(prev.tasks),
        };
      });
    },
    []
  );

  const selectedTask = useMemo(() => {
    if (!selectedTaskId || !snapshot) return null;
    return snapshot.tasks.find((t) => t.id === selectedTaskId) ?? null;
  }, [selectedTaskId, snapshot]);

  return {
    projects,
    activeProjectId,
    setActiveProjectId,
    snapshot,
    loading,
    error,
    connectionStatus,
    lastEventAt,
    selectedTaskId,
    selectedTask,
    setSelectedTaskId,
    refreshBoard,
    refreshProjects,
    optimisticUpdateTasks,
  };
}
