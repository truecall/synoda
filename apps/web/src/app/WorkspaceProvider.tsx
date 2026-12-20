import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Workspace } from '../lib/types';
import { useAuth } from './AuthProvider';

export const WORKSPACE_STORAGE_KEY = 'synoda.workspace';

interface WorkspaceContextValue {
  workspaces: Workspace[];
  workspaceId: string | null;
  currentWorkspace: Workspace | null;
  selectWorkspace: (workspaceId: string) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function readSavedWorkspace(): string | null {
  try {
    return window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeWorkspace(id: string): void {
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, id);
  } catch {
    // ignore storage failures
  }
}

function preferDefault(workspaces: Workspace[]): Workspace | null {
  return workspaces.find((workspace) => workspace.kind === 'work') ?? workspaces[0] ?? null;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { workspaces } = useAuth();
  const queryClient = useQueryClient();
  const [workspaceId, setWorkspaceIdState] = useState<string | null>(() => readSavedWorkspace());

  const activeId = useMemo<string | null>(() => {
    if (workspaces.length === 0) return null;
    if (workspaceId && workspaces.some((workspace) => workspace.id === workspaceId)) return workspaceId;
    const saved = readSavedWorkspace();
    if (saved) {
      const savedWorkspace = workspaces.find((workspace) => workspace.id === saved);
      if (savedWorkspace) return savedWorkspace.id;
    }
    return preferDefault(workspaces)?.id ?? null;
  }, [workspaces, workspaceId]);

  useEffect(() => {
    if (activeId && activeId !== workspaceId) setWorkspaceIdState(activeId);
    if (activeId) storeWorkspace(activeId);
  }, [activeId, workspaceId]);

  const previousIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousIdRef.current;
    if (previous && activeId && previous !== activeId) {
      void queryClient.invalidateQueries();
    }
    previousIdRef.current = activeId;
  }, [activeId, queryClient]);

  const selectWorkspace = useCallback(
    (id: string) => {
      setWorkspaceIdState(id);
      storeWorkspace(id);
    },
    [],
  );

  const currentWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === activeId) ?? null,
    [workspaces, activeId],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({ workspaces, workspaceId: activeId, currentWorkspace, selectWorkspace }),
    [workspaces, activeId, currentWorkspace, selectWorkspace],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return context;
}
