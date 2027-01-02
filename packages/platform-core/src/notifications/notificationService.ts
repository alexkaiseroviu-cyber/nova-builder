// Platform Notification Service - User-facing notifications

export type NotificationType = "info" | "success" | "warning" | "error";

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
  actions?: NotificationAction[];
  persistent?: boolean;
}

export interface NotificationAction {
  label: string;
  onClick: () => void;
}

export interface NotificationOptions {
  type?: NotificationType;
  persistent?: boolean;
  actions?: NotificationAction[];
  autoDismiss?: number; // ms, 0 = no auto-dismiss
}

type NotificationListener = (notifications: Notification[]) => void;

export class NotificationService {
  private notifications: Notification[] = [];
  private listeners = new Set<NotificationListener>();
  private idCounter = 0;
  private autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

  subscribe(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    listener(this.getNotifications());
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snapshot = this.getNotifications();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  show(
    title: string,
    message: string,
    options: NotificationOptions = {}
  ): string {
    const id = `notif-${++this.idCounter}`;
    const notification: Notification = {
      id,
      type: options.type ?? "info",
      title,
      message,
      timestamp: Date.now(),
      read: false,
      ...(options.actions ? { actions: options.actions } : {}),
      ...(options.persistent !== undefined ? { persistent: options.persistent } : {}),
    };

    this.notifications.unshift(notification);

    // Auto-dismiss if configured
    const autoDismiss = options.autoDismiss ?? (options.persistent ? 0 : 5000);
    if (autoDismiss > 0) {
      const timer = setTimeout(() => this.dismiss(id), autoDismiss);
      this.autoDismissTimers.set(id, timer);
    }

    this.notify();
    return id;
  }

  info(title: string, message: string, options?: Omit<NotificationOptions, "type">): string {
    return this.show(title, message, { ...options, type: "info" });
  }

  success(title: string, message: string, options?: Omit<NotificationOptions, "type">): string {
    return this.show(title, message, { ...options, type: "success" });
  }

  warning(title: string, message: string, options?: Omit<NotificationOptions, "type">): string {
    return this.show(title, message, { ...options, type: "warning" });
  }

  error(title: string, message: string, options?: Omit<NotificationOptions, "type">): string {
    return this.show(title, message, {
      ...options,
      type: "error",
      persistent: options?.persistent ?? true,
    });
  }

  dismiss(id: string): void {
    const timer = this.autoDismissTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.autoDismissTimers.delete(id);
    }
    this.notifications = this.notifications.filter((n) => n.id !== id);
    this.notify();
  }

  markRead(id: string): void {
    const notification = this.notifications.find((n) => n.id === id);
    if (notification) {
      notification.read = true;
      this.notify();
    }
  }

  markAllRead(): void {
    for (const notification of this.notifications) {
      notification.read = true;
    }
    this.notify();
  }

  clear(): void {
    for (const timer of this.autoDismissTimers.values()) {
      clearTimeout(timer);
    }
    this.autoDismissTimers.clear();
    this.notifications = [];
    this.notify();
  }

  getNotifications(): Notification[] {
    return [...this.notifications];
  }

  getUnreadCount(): number {
    return this.notifications.filter((n) => !n.read).length;
  }
}

// Singleton instance
export const platformNotifications = new NotificationService();
