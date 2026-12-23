import type { GitIdentity, GitSwitchTarget } from "../git-ipc";
import type { GitApi } from "../contracts/git";
import { bindDomain } from "./endpoint-registry";
import * as gitStatusReads from "../../main/git/working-copy-status";
import * as gitLogReads from "../../main/git/working-copy-log";
import * as gitMutations from "../../main/git/working-copy-mutations";
import { probeGitBinary, setGitBinaryPreference } from "../../main/git/git-binary";



export function initGitHandlers(): void {
    bindDomain<GitApi>({
        gitProbe: async () => probeGitBinary(),
        gitSetBinaryPreference: async (_event, preference) => setGitBinaryPreference(preference),
        gitDetectRepo: async (_event, dir: string) => gitStatusReads.detectRepo(dir),
        gitLog: async (_event, dir: string, options) => gitLogReads.log(dir, options),
        gitShow: async (_event, dir: string, rev: string, path: string) =>
            gitLogReads.show(dir, rev, path),
        gitStatus: async (_event, dir: string) => gitStatusReads.status(dir),
        gitCommitMessage: async (_event, dir: string, hash: string) =>
            gitLogReads.commitMessage(dir, hash),
        gitCommitFiles: async (_event, dir: string, hash: string) =>
            gitLogReads.commitFiles(dir, hash),
        gitStage: async (_event, dir: string, paths: string[]) =>
            gitMutations.stage(dir, paths),
        gitUnstage: async (_event, dir: string, paths: string[]) =>
            gitMutations.unstage(dir, paths),
        gitDiscard: async (_event, dir: string, trackedPaths: string[], untrackedPaths: string[]) =>
            gitMutations.discard(dir, trackedPaths, untrackedPaths),
        gitCommit: async (_event, dir: string, message: string, identity?: GitIdentity) =>
            gitMutations.commit(dir, message, identity),
        gitIdentity: async (_event, dir: string) => gitStatusReads.getIdentity(dir),
        gitRefs: async (_event, dir: string) => gitStatusReads.refs(dir),
        gitSwitch: async (_event, dir: string, target: GitSwitchTarget) =>
            gitMutations.switchTo(dir, target),
        gitCreateBranch: async (_event, dir: string, name: string, startPoint?: string, checkout?: boolean) =>
            gitMutations.createBranch(dir, name, startPoint, checkout),
        gitFetch: async (_event, dir: string, options) => gitMutations.fetch(dir, options),
        gitAheadBehind: async (_event, dir: string) => gitStatusReads.aheadBehind(dir),
        gitPush: async (_event, dir: string, options) => gitMutations.push(dir, options),
        gitPull: async (_event, dir: string, options) => gitMutations.pull(dir, options),
        gitRemoteUrl: async (_event, dir: string, remote: string) =>
            gitStatusReads.remoteUrl(dir, remote),
    });
}
