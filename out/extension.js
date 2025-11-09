"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const child_process_1 = require("child_process");
const util_1 = require("util");
const vscode = __importStar(require("vscode"));
const execAsync = (0, util_1.promisify)(child_process_1.exec);
function activate(context) {
    console.log('SimpleDiff extension is now active!');
    const gitExtension = vscode.extensions.getExtension('vscode.git');
    if (!gitExtension) {
        vscode.window.showErrorMessage('Git extension not found');
        return;
    }
    gitExtension.activate().then(async () => {
        const git = gitExtension.exports.getAPI(1);
        console.log('Git API version:', git.git.version);
        // Register custom content provider for git files
        const gitFileProvider = new GitFileContentProvider();
        const providerDisposable = vscode.workspace.registerTextDocumentContentProvider(GIT_FILE_SCHEME, gitFileProvider);
        context.subscriptions.push(providerDisposable);
        // Wait for repositories to be initialized
        if (git.repositories.length === 0) {
            await new Promise((resolve) => {
                const disposable = git.onDidOpenRepository(() => {
                    disposable.dispose();
                    resolve();
                });
                // If repositories are already open, resolve immediately
                if (git.repositories.length > 0) {
                    disposable.dispose();
                    resolve();
                }
            });
        }
        const treeDataProvider = new CommitDiffTreeProvider(git);
        // Function to initialize with current branch and HEAD commit
        const initializeDefaults = async () => {
            const repository = findRepository(git);
            if (!repository) {
                console.log('Repository not available yet');
                return false;
            }
            if (!repository.state.HEAD) {
                console.log('HEAD not available yet');
                return false;
            }
            // Get current branch name or use HEAD commit if detached
            let currentBranchName = repository.state.HEAD.name;
            if (!currentBranchName) {
                // If detached HEAD, try to get the commit hash directly
                const headCommit = repository.state.HEAD.commit;
                if (headCommit) {
                    // Get commit info directly
                    try {
                        const { stdout } = await execAsync(`git log -1 --pretty=format:"%H|%s|%an|%ad" --date=short ${headCommit}`, { cwd: repository.rootUri.fsPath });
                        const [hash, message, author, date] = stdout.trim().split('|');
                        if (hash) {
                            const commit = { hash, message, author, date };
                            await treeDataProvider.setCurrentCommit(commit);
                            console.log('Initialized with detached HEAD commit:', hash);
                            return true;
                        }
                    }
                    catch (error) {
                        console.error('Error getting HEAD commit:', error);
                    }
                }
                return false;
            }
            console.log('Initializing with branch:', currentBranchName);
            treeDataProvider.setCurrentBranch(currentBranchName);
            // Get HEAD commit from the branch
            try {
                const headCommits = await getCommits(repository.rootUri.fsPath, currentBranchName, 1);
                if (headCommits.length > 0) {
                    console.log('Initializing with commit:', headCommits[0].hash);
                    await treeDataProvider.setCurrentCommit(headCommits[0]);
                    return true;
                }
                else {
                    console.log('No commits found for branch:', currentBranchName);
                }
            }
            catch (error) {
                console.error('Error initializing default commit:', error);
            }
            return true;
        };
        // Try to initialize immediately
        const initSuccess = await initializeDefaults();
        // If initialization failed, try again after a delay
        if (!initSuccess) {
            setTimeout(() => {
                initializeDefaults();
            }, 1000);
        }
        const myView = vscode.window.createTreeView('simplediff-view', {
            treeDataProvider
        });
        // Listen for repository changes and refresh the tree view
        const repoChangeDisposable = git.onDidOpenRepository(() => {
            treeDataProvider.refresh();
            // Re-initialize defaults when repository opens
            initializeDefaults();
        });
        context.subscriptions.push(repoChangeDisposable);
        // Command to select current branch
        const selectCurrentBranchCommand = vscode.commands.registerCommand('simplediff.selectCurrentBranch', async () => {
            let repository = findRepository(git);
            if (!repository) {
                // Wait a bit and try again
                await new Promise(resolve => setTimeout(resolve, 500));
                repository = findRepository(git);
            }
            if (!repository) {
                vscode.window.showErrorMessage('No Git repository found. Please open a folder with a Git repository.');
                return;
            }
            const branches = await getBranches(repository.rootUri.fsPath);
            if (branches.length === 0) {
                vscode.window.showInformationMessage('No branches found');
                return;
            }
            const items = branches.map(branch => ({
                label: branch,
                description: branch === repository.state.HEAD?.name ? 'Current branch' : ''
            }));
            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: 'Select branch for current commit',
                matchOnDescription: true
            });
            if (selected) {
                treeDataProvider.setCurrentBranch(selected.label);
                // Automatically show commit selection after branch selection
                const commits = await getCommits(repository.rootUri.fsPath, selected.label);
                if (commits.length === 0) {
                    vscode.window.showInformationMessage(`No commits found in branch ${selected.label}`);
                    return;
                }
                const commitItems = commits.map(c => ({
                    label: c.hash.substring(0, 8),
                    description: c.message,
                    detail: `${c.author} • ${c.date}`,
                    commit: c
                }));
                const selectedCommit = await vscode.window.showQuickPick(commitItems, {
                    placeHolder: `Select commit from branch ${selected.label}`,
                    matchOnDescription: true,
                    matchOnDetail: true
                });
                if (selectedCommit) {
                    await treeDataProvider.setCurrentCommit(selectedCommit.commit);
                }
            }
        });
        // Command to select current commit from selected branch
        const selectCurrentCommitCommand = vscode.commands.registerCommand('simplediff.selectCurrentCommit', async () => {
            let repository = findRepository(git);
            if (!repository) {
                // Wait a bit and try again
                await new Promise(resolve => setTimeout(resolve, 500));
                repository = findRepository(git);
            }
            if (!repository) {
                vscode.window.showErrorMessage('No Git repository found. Please open a folder with a Git repository.');
                return;
            }
            const currentBranch = treeDataProvider.getCurrentBranch();
            if (!currentBranch) {
                vscode.window.showWarningMessage('Please select a branch first using "Select Current Branch"');
                return;
            }
            const commits = await getCommits(repository.rootUri.fsPath, currentBranch);
            if (commits.length === 0) {
                vscode.window.showInformationMessage(`No commits found in branch ${currentBranch}`);
                return;
            }
            const items = commits.map(c => ({
                label: c.hash.substring(0, 8),
                description: c.message,
                detail: `${c.author} • ${c.date}`,
                commit: c
            }));
            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: `Select commit from branch ${currentBranch}`,
                matchOnDescription: true,
                matchOnDetail: true
            });
            if (selected) {
                await treeDataProvider.setCurrentCommit(selected.commit);
            }
        });
        // Command to select base branch
        const selectBaseBranchCommand = vscode.commands.registerCommand('simplediff.selectBaseBranch', async () => {
            let repository = findRepository(git);
            if (!repository) {
                // Wait a bit and try again
                await new Promise(resolve => setTimeout(resolve, 500));
                repository = findRepository(git);
            }
            if (!repository) {
                vscode.window.showErrorMessage('No Git repository found. Please open a folder with a Git repository.');
                return;
            }
            const branches = await getBranches(repository.rootUri.fsPath);
            if (branches.length === 0) {
                vscode.window.showInformationMessage('No branches found');
                return;
            }
            const items = branches.map(branch => ({
                label: branch,
                description: branch === repository.state.HEAD?.name ? 'Current branch' : ''
            }));
            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: 'Select branch to compare with',
                matchOnDescription: true
            });
            if (selected) {
                treeDataProvider.setBaseBranch(selected.label);
                // Automatically show commit selection after branch selection
                const commits = await getCommits(repository.rootUri.fsPath, selected.label);
                if (commits.length === 0) {
                    vscode.window.showInformationMessage(`No commits found in branch ${selected.label}`);
                    return;
                }
                const commitItems = commits.map(c => ({
                    label: c.hash.substring(0, 8),
                    description: c.message,
                    detail: `${c.author} • ${c.date}`,
                    commit: c
                }));
                const selectedCommit = await vscode.window.showQuickPick(commitItems, {
                    placeHolder: `Select commit from branch ${selected.label}`,
                    matchOnDescription: true,
                    matchOnDetail: true
                });
                if (selectedCommit) {
                    treeDataProvider.setBaseCommit(selectedCommit.commit);
                }
            }
        });
        // Command to select base commit from selected branch
        const selectBaseCommitCommand = vscode.commands.registerCommand('simplediff.selectBaseCommit', async () => {
            let repository = findRepository(git);
            if (!repository) {
                // Wait a bit and try again
                await new Promise(resolve => setTimeout(resolve, 500));
                repository = findRepository(git);
            }
            if (!repository) {
                vscode.window.showErrorMessage('No Git repository found. Please open a folder with a Git repository.');
                return;
            }
            const baseBranch = treeDataProvider.getBaseBranch();
            if (!baseBranch) {
                vscode.window.showWarningMessage('Please select a branch first using "Select Base Branch"');
                return;
            }
            const commits = await getCommits(repository.rootUri.fsPath, baseBranch);
            if (commits.length === 0) {
                vscode.window.showInformationMessage(`No commits found in branch ${baseBranch}`);
                return;
            }
            const items = commits.map(c => ({
                label: c.hash.substring(0, 8),
                description: c.message,
                detail: `${c.author} • ${c.date}`,
                commit: c
            }));
            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: `Select commit from branch ${baseBranch}`,
                matchOnDescription: true,
                matchOnDetail: true
            });
            if (selected) {
                treeDataProvider.setBaseCommit(selected.commit);
            }
        });
        // Command to clear selections
        const clearSelectionsCommand = vscode.commands.registerCommand('simplediff.clearSelections', () => {
            treeDataProvider.clearSelections();
        });
        context.subscriptions.push(myView);
        context.subscriptions.push(selectCurrentBranchCommand);
        context.subscriptions.push(selectCurrentCommitCommand);
        context.subscriptions.push(selectBaseBranchCommand);
        context.subscriptions.push(selectBaseCommitCommand);
        context.subscriptions.push(clearSelectionsCommand);
    });
}
// Helper function to find repository for current workspace
function findRepository(git) {
    // If no repositories are available, return null
    if (!git.repositories || git.repositories.length === 0) {
        return null;
    }
    // If workspace folders exist, try to find matching repository
    if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
        const workspacePath = vscode.workspace.workspaceFolders[0].uri.fsPath;
        // First, try to find a repository that matches the workspace path
        for (const repo of git.repositories) {
            if (repo.rootUri) {
                const repoPath = repo.rootUri.fsPath;
                // Check if workspace is inside the repo, or if repo is inside workspace
                if (workspacePath.startsWith(repoPath) || repoPath.startsWith(workspacePath)) {
                    return repo;
                }
            }
        }
    }
    // If no match found, return the first available repository
    return git.repositories[0];
}
// Helper function to get commits from git
async function getCommits(repoPath, branch, limit = 100) {
    try {
        // If branch is specified, get commits from that branch
        const branchArg = branch ? ` ${branch}` : '';
        const { stdout } = await execAsync(`git log --pretty=format:"%H|%s|%an|%ad" --date=short -n ${limit}${branchArg}`, { cwd: repoPath });
        return stdout
            .split('\n')
            .filter(line => line.trim())
            .map(line => {
            const [hash, message, author, date] = line.split('|');
            return { hash, message, author, date };
        });
    }
    catch (error) {
        console.error('Error getting commits:', error);
        return [];
    }
}
// Helper function to get branches from git
async function getBranches(repoPath) {
    try {
        const { stdout } = await execAsync(`git branch -a --format="%(refname:short)"`, { cwd: repoPath });
        return stdout
            .split('\n')
            .filter(line => line.trim())
            .filter(branch => !branch.startsWith('HEAD'));
    }
    catch (error) {
        console.error('Error getting branches:', error);
        return [];
    }
}
// Helper function to get branch name for a commit
async function getBranchForCommit(repoPath, commitHash) {
    try {
        const { stdout } = await execAsync(`git branch -a --contains ${commitHash} --format="%(refname:short)"`, { cwd: repoPath });
        const branches = stdout
            .split('\n')
            .filter(line => line.trim())
            .filter(branch => !branch.startsWith('HEAD'));
        return branches.length > 0 ? branches[0] : undefined;
    }
    catch (error) {
        console.error('Error getting branch for commit:', error);
        return undefined;
    }
}
// Helper function to get changed files between two commits
async function getChangedFiles(repoPath, baseCommit, currentCommit) {
    try {
        const { stdout } = await execAsync(`git diff --name-only ${baseCommit} ${currentCommit}`, { cwd: repoPath });
        return stdout
            .split('\n')
            .filter(line => line.trim());
    }
    catch (error) {
        console.error('Error getting changed files:', error);
        return [];
    }
}
// Custom URI scheme for git file content
const GIT_FILE_SCHEME = 'gitfile';
// TextDocumentContentProvider to fetch file content from git
class GitFileContentProvider {
    async provideTextDocumentContent(uri) {
        const params = new URLSearchParams(uri.query);
        const ref = params.get('ref');
        const repoPath = params.get('repo');
        const filePath = params.get('path');
        if (!ref || !repoPath || !filePath) {
            throw new Error('Invalid git file URI parameters');
        }
        try {
            // Use git show to get file content at specific commit
            const { stdout } = await execAsync(`git show ${ref}:${filePath}`, { cwd: repoPath });
            return stdout;
        }
        catch (error) {
            console.error(`Error fetching file ${filePath} at commit ${ref}:`, error);
            // Return empty string if file doesn't exist at that commit
            return '';
        }
    }
}
// Helper function to create a custom URI for a git file at a specific commit
function toGitUri(repoRoot, filePath, ref) {
    // File paths from git diff are relative to repo root
    const normalizedPath = filePath.replace(/\\/g, '/'); // Normalize path separators
    // Remove leading slash if present
    const relativePath = normalizedPath.startsWith('/') ? normalizedPath.substring(1) : normalizedPath;
    // Build the full file path for display
    const fullPath = vscode.Uri.joinPath(repoRoot, relativePath);
    // Create a custom URI with our scheme: gitfile://path?ref=hash&repo=repoPath&path=relativePath
    const queryParams = new URLSearchParams({
        ref: ref,
        repo: repoRoot.fsPath,
        path: relativePath
    });
    return vscode.Uri.parse(`${GIT_FILE_SCHEME}:${fullPath.fsPath}?${queryParams.toString()}`);
}
// Helper function to get file icon based on extension
function getFileIcon(filePath) {
    const ext = filePath.split('.').pop()?.toLowerCase();
    const iconMap = {
        'py': 'file-code',
        'js': 'file-code',
        'ts': 'file-code',
        'jsx': 'file-code',
        'tsx': 'file-code',
        'java': 'file-code',
        'cpp': 'file-code',
        'c': 'file-code',
        'cs': 'file-code',
        'go': 'file-code',
        'rs': 'file-code',
        'php': 'file-code',
        'rb': 'file-code',
        'swift': 'file-code',
        'kt': 'file-code',
        'scala': 'file-code',
        'html': 'file-code',
        'css': 'file-code',
        'scss': 'file-code',
        'sass': 'file-code',
        'less': 'file-code',
        'json': 'file-code',
        'xml': 'file-code',
        'yaml': 'file-code',
        'yml': 'file-code',
        'md': 'markdown',
        'txt': 'file-text',
        'sh': 'terminal',
        'bash': 'terminal',
        'zsh': 'terminal',
        'ps1': 'terminal',
        'bat': 'terminal',
        'sql': 'database',
        'png': 'file-media',
        'jpg': 'file-media',
        'jpeg': 'file-media',
        'gif': 'file-media',
        'svg': 'file-media',
        'pdf': 'file-pdf',
    };
    return new vscode.ThemeIcon(iconMap[ext || ''] || 'file');
}
class ChangedFilesItem extends vscode.TreeItem {
    filePath;
    baseUri;
    currentUri;
    constructor(filePath, baseUri, currentUri) {
        super(filePath, vscode.TreeItemCollapsibleState.None);
        this.filePath = filePath;
        this.baseUri = baseUri;
        this.currentUri = currentUri;
        this.iconPath = getFileIcon(filePath);
        this.command = {
            command: 'vscode.diff',
            title: 'View Diff',
            arguments: [baseUri, currentUri, filePath]
        };
    }
}
class ChangedFilesGroup extends vscode.TreeItem {
    count;
    constructor(count) {
        super(`Changed Files (${count})`, vscode.TreeItemCollapsibleState.Collapsed);
        this.count = count;
        this.iconPath = new vscode.ThemeIcon('git-compare');
        this.contextValue = 'changedFilesGroup';
    }
}
class CommitDiffTreeProvider {
    _currentCommit;
    _currentBranch;
    _baseCommit;
    _baseBranch;
    _onDidChangeTreeData = new vscode.EventEmitter();
    onDidChangeTreeData = this._onDidChangeTreeData.event;
    git;
    _changedFiles = [];
    constructor(git) {
        this.git = git;
    }
    setCurrentBranch(branch) {
        this._currentBranch = branch;
        this._currentCommit = undefined; // Clear commit when branch changes
        this.refresh();
    }
    getCurrentBranch() {
        return this._currentBranch;
    }
    async setCurrentCommit(commit) {
        this._currentCommit = commit;
        this._changedFiles = []; // Clear changed files to reload them
        this.refresh();
    }
    setBaseCommit(commit) {
        this._baseCommit = commit;
        this._changedFiles = []; // Clear changed files to reload them
        this.refresh();
    }
    setBaseBranch(branch) {
        this._baseBranch = branch;
        this._baseCommit = undefined; // Clear commit when branch changes
        this.refresh();
    }
    getBaseBranch() {
        return this._baseBranch;
    }
    setChangedFiles(files) {
        this._changedFiles = files;
        this.refresh();
    }
    clearSelections() {
        this._currentCommit = undefined;
        this._currentBranch = undefined;
        this._baseCommit = undefined;
        this._baseBranch = undefined;
        this._changedFiles = [];
        // Re-initialize with current branch and HEAD
        const repository = findRepository(this.git);
        if (repository && repository.state.HEAD) {
            const currentBranchName = repository.state.HEAD.name;
            if (currentBranchName) {
                this.setCurrentBranch(currentBranchName);
                // Get HEAD commit asynchronously
                getCommits(repository.rootUri.fsPath, currentBranchName, 1).then(async (commits) => {
                    if (commits.length > 0) {
                        await this.setCurrentCommit(commits[0]);
                    }
                });
            }
        }
        this.refresh();
    }
    refresh() {
        this._onDidChangeTreeData.fire();
    }
    getTreeItem(element) {
        return element;
    }
    async getChildren(element) {
        // If element is ChangedFilesGroup, return the file items
        if (element instanceof ChangedFilesGroup) {
            return this._changedFiles;
        }
        const items = [];
        try {
            // Try to get repository from git API
            let repository = findRepository(this.git);
            if (!repository) {
                const errorItem = new vscode.TreeItem('No Git repository found');
                errorItem.tooltip = 'Make sure you have opened a folder with a Git repository. The Git extension may still be initializing.';
                return [errorItem];
            }
            // ========== SELECTION SECTION ==========
            const statusHeader = new vscode.TreeItem('📊 Selection', vscode.TreeItemCollapsibleState.None);
            statusHeader.contextValue = 'header';
            items.push(statusHeader);
            // Current - clickable to select
            if (this._currentCommit) {
                const branchInfo = this._currentBranch ? ` [${this._currentBranch}]` : '';
                const currentItem = new vscode.TreeItem(`Current: ${this._currentCommit.hash.substring(0, 8)}${branchInfo}`, vscode.TreeItemCollapsibleState.None);
                currentItem.description = this._currentCommit.message;
                currentItem.command = {
                    command: 'simplediff.selectCurrentBranch',
                    title: 'Change Current Branch/Commit'
                };
                const tooltipBranch = this._currentBranch ? `Branch: ${this._currentBranch}\n` : '';
                currentItem.tooltip = `Click to change\n\nHash: ${this._currentCommit.hash}\n${tooltipBranch}Message: ${this._currentCommit.message}\nAuthor: ${this._currentCommit.author}\nDate: ${this._currentCommit.date}`;
                items.push(currentItem);
            }
            else if (this._currentBranch) {
                const currentBranchItem = new vscode.TreeItem(`Current: [${this._currentBranch}] - No commit selected`, vscode.TreeItemCollapsibleState.None);
                currentBranchItem.command = {
                    command: 'simplediff.selectCurrentBranch',
                    title: 'Change Current Branch'
                };
                currentBranchItem.tooltip = 'Click to change current branch or select commit';
                items.push(currentBranchItem);
            }
            else {
                const noCurrent = new vscode.TreeItem('Current: Not selected', vscode.TreeItemCollapsibleState.None);
                noCurrent.command = {
                    command: 'simplediff.selectCurrentBranch',
                    title: 'Select Current Branch'
                };
                noCurrent.tooltip = 'Click to select current branch';
                items.push(noCurrent);
            }
            // Base - clickable to select
            if (this._baseCommit) {
                const branchInfo = this._baseBranch ? ` [${this._baseBranch}]` : '';
                const baseItem = new vscode.TreeItem(`Base: ${this._baseCommit.hash.substring(0, 8)}${branchInfo}`, vscode.TreeItemCollapsibleState.None);
                baseItem.description = this._baseCommit.message;
                baseItem.command = {
                    command: 'simplediff.selectBaseBranch',
                    title: 'Change Base Branch/Commit'
                };
                const tooltipBranch = this._baseBranch ? `Branch: ${this._baseBranch}\n` : '';
                baseItem.tooltip = `Click to change\n\nHash: ${this._baseCommit.hash}\n${tooltipBranch}Message: ${this._baseCommit.message}\nAuthor: ${this._baseCommit.author}\nDate: ${this._baseCommit.date}`;
                items.push(baseItem);
            }
            else if (this._baseBranch) {
                const baseBranchItem = new vscode.TreeItem(`Base: [${this._baseBranch}] - No commit selected`, vscode.TreeItemCollapsibleState.None);
                baseBranchItem.command = {
                    command: 'simplediff.selectBaseBranch',
                    title: 'Change Base Branch'
                };
                baseBranchItem.tooltip = 'Click to change base branch or select commit';
                items.push(baseBranchItem);
            }
            else {
                const noBase = new vscode.TreeItem('Base: Not selected', vscode.TreeItemCollapsibleState.None);
                noBase.command = {
                    command: 'simplediff.selectBaseBranch',
                    title: 'Select Base Branch'
                };
                noBase.tooltip = 'Click to select base branch';
                items.push(noBase);
            }
            // Add separator before diff files
            if (this._currentCommit && this._baseCommit) {
                const separator3 = new vscode.TreeItem('─────────────────', vscode.TreeItemCollapsibleState.None);
                separator3.contextValue = 'separator';
                items.push(separator3);
            }
            // Show diff files if both commits are selected
            if (this._currentCommit && this._baseCommit) {
                if (this._changedFiles.length > 0) {
                    // Use existing changed files group
                    const changedFilesGroup = new ChangedFilesGroup(this._changedFiles.length);
                    items.push(changedFilesGroup);
                }
                else {
                    // Load changed files if not already loaded
                    try {
                        console.log('Getting changed files between commits:', this._baseCommit.hash, 'and', this._currentCommit.hash);
                        const changedFilePaths = await getChangedFiles(repository.rootUri.fsPath, this._baseCommit.hash, this._currentCommit.hash);
                        console.log('Found changed files:', changedFilePaths.length);
                        if (changedFilePaths.length > 0) {
                            // Create ChangedFilesItem objects
                            const fileItems = [];
                            for (const filePath of changedFilePaths) {
                                const baseUri = toGitUri(repository.rootUri, filePath, this._baseCommit.hash);
                                const currentUri = toGitUri(repository.rootUri, filePath, this._currentCommit.hash);
                                fileItems.push(new ChangedFilesItem(filePath, baseUri, currentUri));
                            }
                            this.setChangedFiles(fileItems);
                            const changedFilesGroup = new ChangedFilesGroup(fileItems.length);
                            items.push(changedFilesGroup);
                        }
                        else {
                            const noChangesItem = new vscode.TreeItem('No changes found');
                            noChangesItem.iconPath = new vscode.ThemeIcon('info');
                            items.push(noChangesItem);
                        }
                    }
                    catch (error) {
                        console.error('Error getting changed files:', error);
                        const errorItem = new vscode.TreeItem(`Error loading files: ${error.message || 'Unknown error'}`);
                        errorItem.iconPath = new vscode.ThemeIcon('error');
                        errorItem.tooltip = error.stack || error.message;
                        items.push(errorItem);
                    }
                }
            }
            return items;
        }
        catch (error) {
            console.error('Error in getChildren:', error);
            return [new vscode.TreeItem(`Error: ${error.message || 'Unknown error'}`)];
        }
    }
}
function deactivate() { }
//# sourceMappingURL=extension.js.map