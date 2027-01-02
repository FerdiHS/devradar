export interface ApplicationMutationGuard {
	run<T>(operation: () => Promise<T>): Promise<T>;
	onIdle(callback: () => void): () => void;
	tryRun<T>(
		operation: () => Promise<T>,
	): Promise<
		| { readonly kind: 'acquired'; readonly value: T }
		| { readonly kind: 'busy' }
	>;
}

export function createApplicationMutationGuard(): ApplicationMutationGuard {
	let tail = Promise.resolve();
	let pendingOperations = 0;
	const idleListeners = new Set<() => void>();

	const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
		const previous = tail;
		let release!: () => void;
		tail = new Promise<void>((resolve) => {
			release = resolve;
		});
		pendingOperations += 1;

		return (async () => {
			await previous;
			try {
				return await operation();
			} finally {
				pendingOperations -= 1;
				release();
				if (pendingOperations === 0) {
					for (const listener of [...idleListeners]) {
						if (pendingOperations !== 0) break;
						idleListeners.delete(listener);
						try {
							listener();
						} catch {
							// Observers cannot interfere with releasing the mutation guard.
						}
					}
				}
			}
		})();
	};

	return {
		run: enqueue,
		onIdle: (callback) => {
			if (pendingOperations === 0) {
				callback();
				return () => {};
			}
			idleListeners.add(callback);
			return () => idleListeners.delete(callback);
		},
		tryRun: async <T>(operation: () => Promise<T>) => {
			if (pendingOperations > 0) return { kind: 'busy' } as const;
			const value = await enqueue(operation);
			return { kind: 'acquired', value } as const;
		},
	};
}
