export interface ApplicationMutationGuard {
	run<T>(operation: () => Promise<T>): Promise<T>;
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
			}
		})();
	};

	return {
		run: enqueue,
		tryRun: async <T>(operation: () => Promise<T>) => {
			if (pendingOperations > 0) return { kind: 'busy' } as const;
			const value = await enqueue(operation);
			return { kind: 'acquired', value } as const;
		},
	};
}
