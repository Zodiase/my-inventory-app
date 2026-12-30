export const PHONE_APP_CONFIG_SHA256: string;
export interface PhoneAppTarget {
    env: Record<string, string | undefined>;
    project: string;
    baseURL: string | undefined;
    pageURL: string | null;
    configHash: string;
    configPath: string | undefined;
    cwd: string;
    workers: number;
    retries: number;
    fullyParallel: boolean;
    forbidOnly: boolean;
}
export function assertPhoneAppTarget(input: PhoneAppTarget): { laneChecked: true; runtimeOwnershipProven: false };
