export interface PatchNotes {
	id: string | null;
	title: string;
	link: string;
	markdown: string;
	pubDate: Date | null;
}

export interface SteamUpToDateResponse {
	response: {
		up_to_date: boolean;
		required_version?: number;
	};
}

export interface PendingUpdate {
	version: string;
	detectedAt: number;
}
