/**
 * Docker Build Library for EEZ Projects
 *
 * Core functionality for Docker-based builds separated from CLI interface
 */

import * as fs from "fs";
import * as path from "path";
import { spawn, spawnSync, ChildProcess } from "child_process";
import * as crypto from "crypto";

// Global state for abort handling
let abortRequested = false;
let runningProcesses: ChildProcess[] = [];
let currentContainerId: string | null = null;

// Cached Docker executable path. `undefined` means unresolved.
let dockerCommandPath: string | null | undefined;

// Global state for incremental builds
let lastProjectInfo: ProjectInfo | null = null;

function getDockerCommandPath(): string | null {
    if (dockerCommandPath !== undefined) {
        return dockerCommandPath;
    }

    const candidates =
        process.platform === "darwin"
            ? [
                  "docker",
                  "/usr/local/bin/docker",
                  "/opt/homebrew/bin/docker",
                  "/Applications/Docker.app/Contents/Resources/bin/docker"
              ]
            : ["docker"];

    for (const candidate of candidates) {
        if (candidate.includes(path.sep) && !fs.existsSync(candidate)) {
            continue;
        }

        let result = spawnSync(candidate, ["--version"], {
            shell: false,
            stdio: "pipe"
        });

        // Keep compatibility with environments where shell resolution is required.
        if (result.status !== 0 && candidate === "docker") {
            result = spawnSync(candidate, ["--version"], {
                shell: true,
                stdio: "pipe"
            });
        }

        if (result.status === 0) {
            dockerCommandPath = candidate;
            return dockerCommandPath;
        }
    }

    dockerCommandPath = null;
    return dockerCommandPath;
}

function resolveCommand(command: string): string {
    if (command !== "docker") {
        return command;
    }

    return getDockerCommandPath() || command;
}

export interface BuildConfig {
    repositoryName: string;
    dockerVolumeName: string;
    dockerBuildPath: string;
}

export interface FontInfo {
    localPath: string; // Absolute path on local system
    targetPath: string; // Path in Docker container (/fonts/...)
    fileName: string; // Font file name
}

export interface FileManifest {
    [relativePath: string]: string; // relativePath -> file hash
}

export interface ProjectInfo {
    lvglVersion: string;
    flowSupport: boolean;
    projectDir: string;
    uiDir: string;
    destinationFolder: string;
    displayWidth: number;
    displayHeight: number;
    fonts: FontInfo[]; // Array of FreeType fonts to include
    encoderGroup?: string; // Default group for encoder in simulator
    keyboardGroup?: string; // Default group for keyboard in simulator
    fileManifest?: FileManifest; // Manifest of source files with hashes
}

export interface CommandResult {
    success: boolean;
    output?: string;
    error?: string;
}

export type LogFunction = (
    message: string,
    type?: "info" | "success" | "error" | "warning"
) => void;

/**
 * Request abort of current operation
 */
export function abortBuild(): void {
    abortRequested = true;

    // Kill all running processes
    for (const proc of runningProcesses) {
        try {
            if (!proc.killed && proc.pid) {
                // On Windows, use taskkill to kill the entire process tree
                if (process.platform === "win32") {
                    try {
                        spawnSync(
                            "taskkill",
                            ["/pid", proc.pid.toString(), "/T", "/F"],
                            {
                                shell: true
                            }
                        );
                    } catch (e) {
                        // Fallback to regular kill
                        proc.kill("SIGKILL");
                    }
                } else {
                    // On Unix, send SIGTERM then SIGKILL
                    proc.kill("SIGTERM");
                    setTimeout(() => {
                        if (!proc.killed) {
                            proc.kill("SIGKILL");
                        }
                    }, 1000);
                }
            }
        } catch (error) {
            // Ignore errors during cleanup
        }
    }
    runningProcesses = [];

    // Stop any running Docker containers
    if (currentContainerId) {
        try {
            spawnSync(resolveCommand("docker"), ["stop", currentContainerId], {
                shell: true,
                timeout: 5000
            });
        } catch (error) {
            // Ignore errors during cleanup
        }
    }
}

/**
 * Reset abort state (call before starting new build)
 */
export function resetAbort(): void {
    abortRequested = false;
    runningProcesses = [];
    currentContainerId = null;
}

/**
 * Check if abort was requested
 */
export function isAbortRequested(): boolean {
    return abortRequested;
}

/**
 * Stop any running Docker containers and clean up
 */
export async function stopRunningContainers(
    config: BuildConfig,
    log: LogFunction
): Promise<void> {
    try {
        // Stop containers managed by docker compose
        log("Stopping any running containers...");
        const result = spawnSync(
            resolveCommand("docker"),
            ["compose", "down", "--remove-orphans"],
            {
                cwd: config.dockerBuildPath,
                shell: true,
                timeout: 15000
            }
        );
        if (result.status === 0) {
            log("Containers stopped successfully");
        }
    } catch (error) {
        // Ignore errors during cleanup
    }

    // Also stop tracked container if any
    if (currentContainerId) {
        try {
            spawnSync(resolveCommand("docker"), ["stop", currentContainerId], {
                cwd: config.dockerBuildPath,
                shell: true,
                timeout: 10000
            });
        } catch (error) {
            // Ignore errors during cleanup
        }
        currentContainerId = null;
    }
}

/**
 * Calculate MD5 hash of a file
 */
function calculateFileHash(filePath: string): string {
    const content = fs.readFileSync(filePath);
    return crypto.createHash("md5").update(content).digest("hex");
}

/**
 * Build a file manifest from a directory (recursively)
 */
function buildFileManifest(baseDir: string): FileManifest {
    const manifest: FileManifest = {};

    function scanDirectory(dir: string) {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                scanDirectory(fullPath);
            } else if (entry.isFile()) {
                const relativePath = path
                    .relative(baseDir, fullPath)
                    .replace(/\\/g, "/");
                manifest[relativePath] = calculateFileHash(fullPath);
            }
        }
    }

    scanDirectory(baseDir);
    return manifest;
}

/**
 * Compare two ProjectInfo objects (excluding fileManifest)
 */
function projectInfoMatches(a: ProjectInfo | null, b: ProjectInfo): boolean {
    if (!a) return false;
    return (
        a.lvglVersion === b.lvglVersion &&
        a.flowSupport === b.flowSupport &&
        a.projectDir === b.projectDir &&
        a.destinationFolder === b.destinationFolder &&
        a.displayWidth === b.displayWidth &&
        a.displayHeight === b.displayHeight &&
        a.encoderGroup === b.encoderGroup &&
        a.keyboardGroup === b.keyboardGroup &&
        JSON.stringify(a.fonts) === JSON.stringify(b.fonts)
    );
}

/**
 * Build ProjectInfo from project data (either from JSON file or in-memory project)
 * @param projectData The project data object (same structure in JSON and memory)
 * @param projectDir The project directory path
 * @param log Logging function
 */
export function buildProjectInfoFromProjectData(
    projectData: any,
    projectDir: string,
    log: LogFunction
): ProjectInfo {
    let lvglVersion = projectData.settings?.general?.lvglVersion;
    const flowSupport = projectData.settings?.general?.flowSupport || false;
    const displayWidth = projectData.settings?.general?.displayWidth || 800;
    const displayHeight = projectData.settings?.general?.displayHeight || 480;
    const destinationFolder =
        projectData.settings?.build?.destinationFolder || "src/ui";

    if (!lvglVersion) {
        throw new Error("LVGL version not specified in project settings");
    }

    // Map unsupported versions to supported ones
    const versionMap: Record<string, string> = {
        "8.3": "8.4.0",
        "8.3.0": "8.4.0",
        "9.0": "9.2.2",
        "9.0.0": "9.2.2"
    };

    if (versionMap[lvglVersion]) {
        log(
            `LVGL version ${lvglVersion} mapped to ${versionMap[lvglVersion]}`,
            "info"
        );
        lvglVersion = versionMap[lvglVersion];
    }

    const normalizedDestination = destinationFolder.replace(/\\/g, "/");
    const uiDir = path.join(projectDir, normalizedDestination);

    // Check if destination folder exists
    if (!fs.existsSync(uiDir)) {
        throw new Error(`Build destination directory not found at: ${uiDir}`);
    }

    // Parse fonts
    const fonts: FontInfo[] = [];
    if (projectData.fonts && Array.isArray(projectData.fonts)) {
        for (const font of projectData.fonts) {
            if (font.lvglUseFreeType === true) {
                const localFontPath = path.join(
                    projectDir,
                    font.source.filePath.replace(/\\/g, "/")
                );
                const targetFontPath = font.lvglFreeTypeFilePath;
                const fontFileName = path.basename(localFontPath);

                // Validate that font file exists
                if (!fs.existsSync(localFontPath)) {
                    log(
                        `Warning: Font file not found: ${localFontPath}`,
                        "warning"
                    );
                    continue;
                }

                fonts.push({
                    localPath: localFontPath,
                    targetPath: targetFontPath,
                    fileName: fontFileName
                });

                log(
                    `Found FreeType font: ${fontFileName} -> ${targetFontPath}`
                );
            }
        }
    }

    if (fonts.length > 0) {
        log(`Total FreeType fonts to include: ${fonts.length}`, "success");
    }

    // Parse lvglGroups for encoder and keyboard group settings
    const encoderGroup =
        projectData.lvglGroups?.defaultGroupForEncoderInSimulator;
    const keyboardGroup =
        projectData.lvglGroups?.defaultGroupForKeyboardInSimulator;

    if (encoderGroup) {
        log(`Encoder group: ${encoderGroup}`);
    }
    if (keyboardGroup) {
        log(`Keyboard group: ${keyboardGroup}`);
    }

    log(
        `Detected project: LVGL ${lvglVersion} (${
            flowSupport ? "with" : "no"
        } flow support)`,
        "success"
    );
    log(`Display: ${displayWidth}x${displayHeight}`);
    log(`UI directory: ${uiDir}`);

    // Build file manifest for incremental builds
    log("Building file manifest...");
    const fileManifest = buildFileManifest(uiDir);
    const fileCount = Object.keys(fileManifest).length;
    log(`Tracked ${fileCount} source file(s)`);

    return {
        lvglVersion,
        flowSupport,
        projectDir,
        uiDir,
        destinationFolder: normalizedDestination,
        displayWidth,
        displayHeight,
        fonts,
        encoderGroup,
        keyboardGroup,
        fileManifest
    };
}

/**
 * Read and parse the EEZ project file
 */
export async function readProjectFile(
    projectPath: string,
    log: LogFunction
): Promise<ProjectInfo> {
    log(`Reading project file: ${projectPath}`);

    if (!fs.existsSync(projectPath)) {
        throw new Error(`Project file not found: ${projectPath}`);
    }

    const content = fs.readFileSync(projectPath, "utf8");
    const projectData = JSON.parse(content);
    const projectDir = path.dirname(projectPath);

    return buildProjectInfoFromProjectData(projectData, projectDir, log);
}

/**
 * Run a command and return the result
 */
function runCommand(
    command: string,
    args: string[],
    cwd: string | undefined,
    env: Record<string, string> | undefined,
    log: LogFunction,
    skipStdoutLogging: boolean = false
): Promise<CommandResult> {
    return new Promise(resolve => {
        // Check if abort was requested before starting
        if (abortRequested) {
            resolve({
                success: false,
                error: "Operation aborted by user"
            });
            return;
        }

        const effectiveCommand = resolveCommand(command);

        log(`Running: ${command} ${args.join(" ")}`);

        const mergedEnv = { ...process.env, ...env };
        const proc = spawn(effectiveCommand, args, {
            cwd: cwd || process.cwd(),
            env: mergedEnv,
            shell: true
        });

        // Track this process
        runningProcesses.push(proc);

        let stdout = "";
        let stderr = "";

        if (!skipStdoutLogging) {
            proc.stdout?.on("data", data => {
                const text = data.toString();
                stdout += text;
                // Log each line to the UI
                const lines = text.split("\n");
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed) {
                        log(trimmed);
                    }
                }
            });
        }

        proc.stderr?.on("data", data => {
            const text = data.toString();
            stderr += text;
            // Filter out Docker noise and log to UI
            if (!shouldFilterDockerMessage(text)) {
                const lines = text.split("\n");
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed) {
                        log(trimmed, "warning");
                    }
                }
            }
        });

        proc.on("close", code => {
            // Remove from tracking
            const index = runningProcesses.indexOf(proc);
            if (index > -1) runningProcesses.splice(index, 1);

            if (abortRequested) {
                resolve({
                    success: false,
                    error: "Operation aborted by user"
                });
            } else {
                resolve({
                    success: code === 0,
                    output: stdout,
                    error: stderr
                });
            }
        });

        proc.on("error", error => {
            // Remove from tracking
            const index = runningProcesses.indexOf(proc);
            if (index > -1) runningProcesses.splice(index, 1);

            resolve({
                success: false,
                error: error.message
            });
        });
    });
}

/**
 * Run a command silently (suppress output)
 */
function runCommandSilent(
    command: string,
    args: string[],
    cwd: string | undefined,
    env: Record<string, string> | undefined
): Promise<CommandResult> {
    return new Promise(resolve => {
        const effectiveCommand = resolveCommand(command);
        const mergedEnv = { ...process.env, ...env };
        const proc = spawn(effectiveCommand, args, {
            cwd: cwd || process.cwd(),
            env: mergedEnv,
            shell: true,
            stdio: "pipe"
        });

        let stdout = "";
        let stderr = "";

        proc.stdout?.on("data", data => {
            stdout += data.toString();
        });

        proc.stderr?.on("data", data => {
            stderr += data.toString();
        });

        proc.on("close", code => {
            resolve({
                success: code === 0,
                output: stdout,
                error: stderr
            });
        });

        proc.on("error", error => {
            resolve({
                success: false,
                error: error.message
            });
        });
    });
}

/**
 * Filter out Docker noise messages
 */
function shouldFilterDockerMessage(text: string): boolean {
    const filters = [
        "Found orphan containers",
        "Container docker-build-emscripten-build-run-",
        "Container ID:",
        "--remove-orphans flag",
        "cache:INFO"
    ];

    if (filters.some(filter => text.includes(filter))) {
        return true;
    }

    // Filter out 64-character container IDs (hex strings on their own line)
    const isContainerId = /^[a-f0-9]{64}$/.test(text.trim());
    return isContainerId;
}

/**
 * Check if Docker is installed and running
 */
export async function checkDocker(log: LogFunction): Promise<boolean> {
    log("Checking Docker status...");

    const dockerCommand = getDockerCommandPath();
    if (!dockerCommand) {
        log("Docker is not installed. Please install Docker Desktop.", "error");
        return false;
    }

    // Check if Docker daemon is running
    let psResult = spawnSync(dockerCommand, ["ps"], {
        shell: false,
        stdio: "pipe"
    });

    if (psResult.status !== 0 && dockerCommand === "docker") {
        psResult = spawnSync(dockerCommand, ["ps"], {
            shell: true,
            stdio: "pipe"
        });
    }

    if (psResult.status !== 0) {
        log("Docker is not running. Please start Docker Desktop.", "error");
        return false;
    }

    log("Docker is ready.", "success");
    return true;
}

/**
 * Create a temporary Docker container
 */
async function createTempContainer(
    config: BuildConfig,
    env: Record<string, string>,
    log: LogFunction
): Promise<string> {
    const result = await runCommandSilent(
        "docker",
        ["compose", "run", "-d", "emscripten-build", "sleep", "infinity"],
        config.dockerBuildPath,
        env
    );

    if (!result.success || !result.output) {
        if (result.error) {
            log(`Container creation error: ${result.error}`, "error");
        }
        throw new Error("Failed to create temporary container");
    }

    const containerId = result.output.trim();

    // Track container ID for abort handling
    currentContainerId = containerId;

    return containerId;
}

/**
 * Setup the Docker environment and project files
 */
export async function setupProject(
    projectInfo: ProjectInfo,
    config: BuildConfig,
    log: LogFunction
): Promise<{ skipEmcmakeCmake: boolean }> {
    const startTime = Date.now();
    log("=== Step 1/3: Setup ===");

    if (abortRequested) {
        throw new Error("Operation aborted by user");
    }

    const env = { PROJECT_VOLUME: config.dockerVolumeName };

    // Check if we can do incremental setup
    const canDoIncremental =
        lastProjectInfo &&
        projectInfoMatches(lastProjectInfo, projectInfo) &&
        lastProjectInfo.fileManifest &&
        projectInfo.fileManifest;

    if (canDoIncremental) {
        log(
            "Project configuration unchanged, performing incremental update...",
            "info"
        );
        log(`LVGL version: ${projectInfo.lvglVersion}`, "info");
        const result = await incrementalSetup(
            projectInfo,
            lastProjectInfo!,
            config,
            env,
            log
        );
        lastProjectInfo = projectInfo;
        return result;
    }

    log("Performing full setup...");

    // Step 1: Build Docker image
    log("Building Docker image...");
    let result = await runCommand(
        "docker",
        ["compose", "build"],
        config.dockerBuildPath,
        env,
        log,
        true
    );
    if (!result.success) {
        if (result.error) {
            log(`Docker build error: ${result.error}`, "error");
        }
        throw new Error("Failed to build Docker image");
    }
    log("Docker image built successfully.", "success");

    // Step 1.5: Clean src directory first to remove any leftover files
    log("Cleaning src directory...");
    result = await runCommandSilent(
        "docker",
        ["compose", "run", "--rm", "emscripten-build", "rm", "-rf", "/project/src"],
        config.dockerBuildPath,
        env
    );
    // Ignore errors if src doesn't exist yet

    // Step 2: Check if volume exists and has content
    log("Checking if project is already set up...");
    result = await runCommandSilent(
        "docker",
        ["compose", "run", "--rm", "emscripten-build", "test", "-f", "/project/build.sh"],
        config.dockerBuildPath,
        env
    );

    const projectAlreadySetup = result.success;

    let containerId: string | undefined;

    if (!projectAlreadySetup) {
        // Step 3: Clone repository (only on first setup)
        log("First-time setup: Cloning repository from GitHub...");
        log("Note: This can take several minutes, especially while cloning the LVGL submodule.", "info");

        containerId = await createTempContainer(config, env, log);

        result = await runCommand(
            "docker",
            [
                "exec",
                containerId,
                "sh",
                "-c",
                `"cd /project && git clone --recursive https://github.com/eez-open/${config.repositoryName} ."`
            ],
            config.dockerBuildPath,
            env,
            log
        );

        if (!result.success) {
            await runCommand(
                "docker",
                ["stop", containerId],
                config.dockerBuildPath,
                env,
                log
            );
            throw new Error("Git clone failed");
        }

        log("Repository cloned successfully.", "success");
    } else {
        log("Project already exists in Docker volume. Checking for updates...");

        // Pull latest changes from GitHub
        log("Pulling latest changes from GitHub...");

        result = await runCommand(
            "docker",
            [
                "compose",
                "run",
                "--rm",
                "emscripten-build",
                "sh",
                "-c",
                '"cd /project && git pull"'
            ],
            config.dockerBuildPath,
            env,
            log
        );

        if (!result.success) {
            log("Git pull failed, continuing with existing code...", "warning");
        } else {
            log("Latest changes pulled successfully.", "success");
        }
    }

    // Step 4: Update build files
    log("Updating build files...");
    if (!containerId) {
        containerId = await createTempContainer(config, env, log);
    }

    // Remove and recreate src directory
    log("Preparing src directory...");
    await runCommand(
        "docker",
        [
            "exec",
            containerId,
            "sh",
            "-c",
            '"rm -rf /project/src && mkdir -p /project/src"'
        ],
        config.dockerBuildPath,
        env,
        log
    );

    // Copy build destination directory
    if (!projectInfo.uiDir) {
        await runCommand(
            "docker",
            ["stop", containerId],
            config.dockerBuildPath,
            env,
            log
        );
        throw new Error("UI directory path is missing");
    }

    if (!fs.existsSync(projectInfo.uiDir)) {
        await runCommand(
            "docker",
            ["stop", containerId],
            config.dockerBuildPath,
            env,
            log
        );
        throw new Error(`UI directory not found: ${projectInfo.uiDir}`);
    }

    const resolvedUiDir = path.resolve(projectInfo.uiDir);
    log(`Copying ${resolvedUiDir} to container...`);

    // Copy contents of destination folder directly into /project/src/
    // Quote the source path to handle paths with spaces
    result = await runCommand(
        "docker",
        ["cp", `"${resolvedUiDir}/."`, `${containerId}:/project/src/`],
        config.dockerBuildPath,
        env,
        log
    );

    if (!result.success) {
        await runCommand(
            "docker",
            ["stop", containerId],
            config.dockerBuildPath,
            env,
            log
        );
        throw new Error("Failed to copy build destination directory");
    }

    // Update timestamps to ensure CMake detects changes
    await runCommand(
        "docker",
        [
            "exec",
            containerId,
            "sh",
            "-c",
            "\"find /project/src -type f \\( -name '*.cpp' -o -name '*.c' -o -name '*.h' \\) -exec touch {} +\""
        ],
        config.dockerBuildPath,
        env,
        log
    );

    // Copy fonts if any are specified
    if (projectInfo.fonts && projectInfo.fonts.length > 0) {
        log(`Copying ${projectInfo.fonts.length} font(s) to container...`);

        // Create fonts directory in container
        await runCommand(
            "docker",
            ["exec", containerId, "mkdir", "-p", "/project/fonts"],
            config.dockerBuildPath,
            env,
            log
        );

        // Copy each font file
        for (const font of projectInfo.fonts) {
            log(`Copying font: ${font.fileName}`);

            // Determine target directory from targetPath
            const targetDir = path.posix.dirname(font.targetPath);
            const targetFileName = path.posix.basename(font.targetPath);

            // Create target directory structure in container
            await runCommand(
                "docker",
                ["exec", containerId, "mkdir", "-p", `/project${targetDir}`],
                config.dockerBuildPath,
                env,
                log
            );

            // Copy the font file to the container
            // Quote the source path to handle paths with spaces
            result = await runCommand(
                "docker",
                [
                    "cp",
                    `"${font.localPath}"`,
                    `${containerId}:/project${targetDir}/${targetFileName}`
                ],
                config.dockerBuildPath,
                env,
                log
            );

            if (!result.success) {
                await runCommand(
                    "docker",
                    ["stop", containerId],
                    config.dockerBuildPath,
                    env,
                    log
                );
                throw new Error(`Failed to copy font file: ${font.fileName}`);
            }
        }

        // Create fonts manifest file for build.sh
        const fontsManifest = projectInfo.fonts
            .map(f => f.targetPath)
            .join("\n");
        const manifestContent = Buffer.from(fontsManifest).toString("base64");

        await runCommand(
            "docker",
            [
                "exec",
                containerId,
                "sh",
                "-c",
                `"echo '${manifestContent}' | base64 -d > /project/fonts.txt"`
            ],
            config.dockerBuildPath,
            env,
            log
        );

        log("Fonts manifest created: /project/fonts.txt", "success");
    }

    // Stop container
    await runCommand(
        "docker",
        ["stop", containerId],
        config.dockerBuildPath,
        env,
        log
    );

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(`Setup completed successfully in ${duration}s!`, "success");

    // Store project info for next build
    lastProjectInfo = projectInfo;

    return { skipEmcmakeCmake: false };
}

/**
 * Perform incremental setup (only update changed files)
 */
async function incrementalSetup(
    projectInfo: ProjectInfo,
    lastProjectInfo: ProjectInfo,
    config: BuildConfig,
    env: Record<string, string>,
    log: LogFunction
): Promise<{ skipEmcmakeCmake: boolean }> {
    const startTime = Date.now();

    const oldManifest = lastProjectInfo.fileManifest!;
    const newManifest = projectInfo.fileManifest!;

    // Find added, modified, and deleted files
    const addedFiles: string[] = [];
    const modifiedFiles: string[] = [];
    const deletedFiles: string[] = [];

    // Check for added and modified files
    for (const [file, hash] of Object.entries(newManifest)) {
        if (!oldManifest[file]) {
            addedFiles.push(file);
        } else if (oldManifest[file] !== hash) {
            modifiedFiles.push(file);
        }
    }

    // Check for deleted files
    for (const file of Object.keys(oldManifest)) {
        if (!newManifest[file]) {
            deletedFiles.push(file);
        }
    }

    const totalChanges =
        addedFiles.length + modifiedFiles.length + deletedFiles.length;

    if (totalChanges === 0) {
        log("No file changes detected, skipping setup.", "success");
        return { skipEmcmakeCmake: true };
    }

    log(
        `Detected changes: ${addedFiles.length} added, ${modifiedFiles.length} modified, ${deletedFiles.length} deleted`
    );

    // Log detailed file changes for debugging
    if (addedFiles.length > 0) {
        log(`Added files: ${addedFiles.join(", ")}`);
    }
    if (modifiedFiles.length > 0) {
        log(`Modified files: ${modifiedFiles.join(", ")}`);
    }
    if (deletedFiles.length > 0) {
        log(`Deleted files: ${deletedFiles.join(", ")}`);
    }

    // Create temp container for file operations
    const containerId = await createTempContainer(config, env, log);

    try {
        // Handle deleted files - batch all deletes into single command
        if (deletedFiles.length > 0) {
            log(`Removing ${deletedFiles.length} deleted file(s)...`);
            const deleteCommands = deletedFiles
                .map(file => `rm -f "/project/src/${file}"`)
                .join(" && ");

            await runCommand(
                "docker",
                ["exec", containerId, "sh", "-c", deleteCommands],
                config.dockerBuildPath,
                env,
                log
            );
        }

        // Handle added and modified files
        const changedFiles = [...addedFiles, ...modifiedFiles];
        if (changedFiles.length > 0) {
            log(`Copying ${changedFiles.length} added/modified file(s)...`);

            // Collect all unique parent directories
            const parentDirs = new Set<string>();
            for (const file of changedFiles) {
                const containerPath = `/project/src/${file}`;
                const parentDir = path.posix.dirname(containerPath);
                parentDirs.add(parentDir);
            }

            // Create all parent directories in a single command
            if (parentDirs.size > 0) {
                const mkdirCommands = Array.from(parentDirs)
                    .map(dir => `mkdir -p "${dir}"`)
                    .join(" && ");

                await runCommand(
                    "docker",
                    ["exec", containerId, "sh", "-c", mkdirCommands],
                    config.dockerBuildPath,
                    env,
                    () => {} // Silent
                );
            }

            // Copy files (must be done individually as docker cp runs outside container)
            for (const file of changedFiles) {
                const localPath = path.join(projectInfo.uiDir, file);
                const containerPath = `/project/src/${file}`;

                const result = await runCommand(
                    "docker",
                    ["cp", `"${localPath}"`, `${containerId}:${containerPath}`],
                    config.dockerBuildPath,
                    env,
                    log
                );

                if (!result.success) {
                    throw new Error(`Failed to copy file: ${file}`);
                }
            }

            // Update timestamps on all copied files in a single command
            log(`Updating timestamps on ${changedFiles.length} file(s)...`);
            const touchCommands = changedFiles
                .map(file => `touch "/project/src/${file}"`)
                .join(" && ");

            await runCommand(
                "docker",
                ["exec", containerId, "sh", "-c", touchCommands],
                config.dockerBuildPath,
                env,
                () => {} // Silent
            );
        }

        // Stop container
        await runCommand(
            "docker",
            ["stop", containerId],
            config.dockerBuildPath,
            env,
            log
        );

        const duration = ((Date.now() - startTime) / 1000).toFixed(1);
        log(`Incremental setup completed in ${duration}s!`, "success");

        // Skip emcmake/cmake if only files were modified (no adds/deletes)
        const skipEmcmakeCmake =
            addedFiles.length === 0 && deletedFiles.length === 0;
        if (skipEmcmakeCmake) {
            log(
                "Only file modifications detected, build will skip CMake reconfiguration"
            );
        }

        return { skipEmcmakeCmake };
    } catch (error) {
        // Cleanup on error
        await runCommand(
            "docker",
            ["stop", containerId],
            config.dockerBuildPath,
            env,
            () => {}
        );
        throw error;
    }
}

/**
 * Build the project using Emscripten
 */
export async function buildProject(
    projectInfo: ProjectInfo,
    config: BuildConfig,
    log: LogFunction,
    skipEmcmakeCmake: boolean = false
): Promise<void> {
    const startTime = Date.now();
    log("=== Step 2/3: Build ===");

    if (abortRequested) {
        throw new Error("Operation aborted by user");
    }

    const env = { PROJECT_VOLUME: config.dockerVolumeName };

    log(
        `Starting build (LVGL ${projectInfo.lvglVersion}, ${projectInfo.displayWidth}x${projectInfo.displayHeight})...`
    );

    // Use the build.sh script with parameters
    let buildCommand = `"./build.sh --lvgl=${projectInfo.lvglVersion} --display-width=${projectInfo.displayWidth} --display-height=${projectInfo.displayHeight}`;

    // Skip CMake reconfiguration if only files were modified
    if (skipEmcmakeCmake) {
        buildCommand += " --skip-emcmake-cmake";
        log(
            "Build will skip CMake reconfiguration (incremental build)",
            "info"
        );
    }

    // Add fonts parameter if fonts are present
    if (projectInfo.fonts && projectInfo.fonts.length > 0) {
        buildCommand += " --fonts=/project/fonts.txt";
    }

    // Add encoder group parameter if specified
    if (projectInfo.encoderGroup) {
        buildCommand += ` --encoder-group=groups.${projectInfo.encoderGroup}`;
    }

    // Add keyboard group parameter if specified
    if (projectInfo.keyboardGroup) {
        buildCommand += ` --keyboard-group=groups.${projectInfo.keyboardGroup}`;
    }

    buildCommand += '"';

    const result = await runCommand(
        "docker",
        ["compose", "run", "--rm", "emscripten-build", "sh", "-c", buildCommand],
        config.dockerBuildPath,
        env,
        log
    );

    if (!result.success) {
        throw new Error("Build failed");
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(`Build completed successfully in ${duration}s!`, "success");
}

/**
 * Extract build output from Docker volume
 */
export async function extractBuild(
    outputPath: string,
    config: BuildConfig,
    log: LogFunction
): Promise<void> {
    const startTime = Date.now();
    log("=== Step 3/3: Extract ===");

    if (abortRequested) {
        throw new Error("Operation aborted by user");
    }

    const env = { PROJECT_VOLUME: config.dockerVolumeName };

    log(`Output path: ${outputPath}`);

    // Clean output directory first
    log("Cleaning output directory...");
    if (fs.existsSync(outputPath)) {
        fs.rmSync(outputPath, { recursive: true, force: true });
        log("Output directory cleaned.");
    }

    // Create fresh output directory
    fs.mkdirSync(outputPath, { recursive: true });

    log("Extracting build files from Docker volume...");

    // Create temp container and copy files
    const containerId = await createTempContainer(config, env, log);

    const requiredFiles = ["index.html", "index.js", "index.wasm"];
    const optionalFiles = ["index.data"];
    const files = [...requiredFiles, ...optionalFiles];

    for (const file of files) {
        const isOptional = optionalFiles.includes(file);

        // For optional files, check if they exist first to avoid error messages
        if (isOptional) {
            const checkResult = await runCommand(
                "docker",
                ["exec", containerId, "test", "-f", `/project/build/${file}`],
                config.dockerBuildPath,
                env,
                () => {} // Silent check
            );
            if (!checkResult.success) {
                log(`${file} not found (optional file, skipping)`);
                continue;
            }
        }

        const destPath = path.join(outputPath, file);
        // Quote the destination path to handle paths with spaces
        const result = await runCommand(
            "docker",
            ["cp", `${containerId}:/project/build/${file}`, `"${destPath}"`],
            config.dockerBuildPath,
            env,
            log
        );

        if (!result.success) {
            await runCommand(
                "docker",
                ["stop", containerId],
                config.dockerBuildPath,
                env,
                log
            );
            throw new Error(`Failed to extract ${file}`);
        }

        // Log file info
        try {
            const stats = fs.statSync(destPath);
            log(`Extracted ${file}: ${stats.size} bytes`);
        } catch (err) {
            log(`Could not stat ${file}: ${(err as Error).message}`, "warning");
        }
    }

    await runCommand(
        "docker",
        ["stop", containerId],
        config.dockerBuildPath,
        env,
        log
    );

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(`Build files extracted successfully in ${duration}s!`, "success");
}

/**
 * Clean build directory
 */
export async function cleanBuild(
    config: BuildConfig,
    log: LogFunction
): Promise<void> {
    const startTime = Date.now();
    log("=== Clean Build Directory ===");

    const env = { PROJECT_VOLUME: config.dockerVolumeName };

    log("Removing build directory...");

    const result = await runCommand(
        "docker",
        ["compose", "run", "--rm", "emscripten-build", "rm", "-rf", "/project/build"],
        config.dockerBuildPath,
        env,
        log
    );

    if (!result.success) {
        throw new Error("Clean build failed");
    }

    // Reset incremental build state since build artifacts are gone
    lastProjectInfo = null;

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(`Build directory cleaned in ${duration}s!`, "success");
}

/**
 * Clean all (delete entire /project directory for fresh start)
 */
export async function cleanAll(
    config: BuildConfig,
    log: LogFunction
): Promise<void> {
    const startTime = Date.now();
    log("=== Clean All ===");

    const env = { PROJECT_VOLUME: config.dockerVolumeName };

    log("Removing all contents from /project directory...");

    const result = await runCommand(
        "docker",
        [
            "compose",
            "run",
            "--rm",
            "emscripten-build",
            "sh",
            "-c",
            '"rm -rf /project/* /project/.*[!.]*"'
        ],
        config.dockerBuildPath,
        env,
        log
    );

    if (!result.success) {
        throw new Error("Clean all failed");
    }

    // Reset incremental build state since everything is gone
    lastProjectInfo = null;

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(
        `Project directory cleaned in ${duration}s. Next build will start from scratch.`,
        "success"
    );
}

//////////////////////////////////////////////////////////////////////////////
// IWILLTBEST fork: LOCAL Emscripten fallback (no Docker).
// Docker Desktop is optional — when it is unavailable we drive the very same
// upstream build (lvgl-simulator-for-studio-docker-build: versions/<v>/
// CMakeLists.txt + main.c + lvgl) with the host emsdk + VS cmake/ninja.
// The project's exported C lands in <projectDir>/.docker-build-work and is
// compiled to the same index.html/js/wasm the Docker path produces.
//////////////////////////////////////////////////////////////////////////////

export interface LocalToolchain {
    emccDir: string; // dir containing emcc(.exe)
    cmake: string;
    ninja: string;
    freetypeLibDir: string; // dir containing libfreetype built for wasm
    freetypeIncludeDir: string;
}

const SIM_REPO_URL =
    "https://github.com/eez-open/lvgl-simulator-for-studio-docker-build";

function quoteWindowsPath(p: string): string {
    // runCommand spawns through a shell: paths with spaces must be quoted
    return p.includes(" ") && !p.startsWith('"') ? '"' + p + '"' : p;
}

function firstExisting(paths: (string | undefined)[]): string | undefined {
    return paths.find(p => !!p && fs.existsSync(p));
}

export async function detectLocalToolchain(
    log: LogFunction
): Promise<LocalToolchain | null> {
    const emsdkRoot = process.env.EMSDK_ROOT || "E:/eez_studio_project/emsdk-main";
    const emccDir = firstExisting([
        process.env.EEZ_SIM_EMCC_DIR,
        path.join(emsdkRoot, "upstream", "emscripten")
    ]);
    if (!emccDir) {
        log("Local Emscripten not found (set EMSDK_ROOT).", "info");
        return null;
    }

    const vsCmake =
        "C:/Program Files/Microsoft Visual Studio/2022/Community/Common7/IDE/CommonExtensions/Microsoft/CMake";
    const cmake = firstExisting([
        process.env.EEZ_SIM_CMAKE,
        path.join(vsCmake, "CMake", "bin", "cmake.exe")
    ]);
    const ninja = firstExisting([
        process.env.EEZ_SIM_NINJA,
        path.join(vsCmake, "Ninja", "ninja.exe")
    ]);
    if (!cmake || !ninja) {
        log(
            "Local cmake/ninja not found (set EEZ_SIM_CMAKE/EEZ_SIM_NINJA).",
            "info"
        );
        return null;
    }

    const ftRoot =
        process.env.EEZ_SIM_FREETYPE || "E:/eez_studio_project/freetype-2.14.1";
    const freetypeLibDir = firstExisting([
        path.join(ftRoot, "build3"),
        path.join(ftRoot, "build")
    ]);
    const freetypeIncludeDir = firstExisting([path.join(ftRoot, "include")]);
    if (!freetypeLibDir || !freetypeIncludeDir) {
        log("Local FreeType (wasm) not found (set EEZ_SIM_FREETYPE).", "info");
        return null;
    }

    log("Local toolchain: emcc=" + emccDir, "info");
    return { emccDir, cmake, ninja, freetypeLibDir, freetypeIncludeDir };
}

function localWorkDir(projectInfo: ProjectInfo): string {
    return path.join(projectInfo.projectDir, ".docker-build-work");
}

async function cloneSimRepoOnce(
    workDir: string,
    lvglVersion: string,
    log: LogFunction
): Promise<void> {
    if (fs.existsSync(path.join(workDir, "build.sh"))) {
        // already cloned — make sure the right lvgl tag is checked out.
        // (a lvgl/.git *file* is a submodule pointer copied from elsewhere —
        // not a usable repo, skip tag operations in that case)
        const lvglGit = path.join(workDir, "lvgl", ".git");
        const usableGit =
            fs.existsSync(lvglGit) && fs.statSync(lvglGit).isDirectory();
        if (usableGit) {
            await runCommand(
                "git",
                ["fetch", "--depth", "1", "origin", "v" + lvglVersion],
                path.join(workDir, "lvgl"),
                undefined,
                log,
                true
            ).catch(() => undefined);
            await runCommand(
                "git",
                ["checkout", "v" + lvglVersion],
                path.join(workDir, "lvgl"),
                undefined,
                log,
                true
            ).catch(() => undefined);
        }
        return;
    }

    fs.mkdirSync(workDir, { recursive: true });
    log("First-time setup: cloning simulator repository (shallow)...", "info");
    const tryClone = async (extraArgs: string[]) =>
        (
            await runCommand(
                "git",
                [...extraArgs, "clone", "--depth", "1", SIM_REPO_URL, "."],
                workDir,
                undefined,
                log
            )
        ).success;

    let ok = await tryClone([]);
    if (!ok) {
        log("Direct clone failed, retrying via local proxy...", "info");
        ok = await tryClone([
            "-c",
            "http.proxy=http://127.0.0.1:59918",
            "-c",
            "https.proxy=http://127.0.0.1:59918"
        ]);
    }
    if (!ok) {
        throw new Error("Failed to clone the simulator repository");
    }

    // lvgl submodule (shallow). lv_drivers is only needed for LVGL < 9.
    log("Fetching LVGL submodule (shallow)...", "info");
    await runCommand(
        "git",
        ["submodule", "update", "--init", "--depth", "1", "lvgl"],
        workDir,
        undefined,
        log
    );
    await runCommand(
        "git",
        ["fetch", "--depth", "1", "origin", "v" + lvglVersion],
        path.join(workDir, "lvgl"),
        undefined,
        log,
        true
    ).catch(() => undefined);
    await runCommand(
        "git",
        ["checkout", "v" + lvglVersion],
        path.join(workDir, "lvgl"),
        undefined,
        log,
        true
    ).catch(() => undefined);
}

function copyDirSync(src: string, dst: string) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, entry.name);
        const d = path.join(dst, entry.name);
        if (entry.isDirectory()) {
            copyDirSync(s, d);
        } else {
            fs.copyFileSync(s, d);
        }
    }
}

function patchLocalCMakeLists(
    workDir: string,
    toolchain: LocalToolchain,
    withWrap: boolean
) {
    const p = path.join(workDir, "CMakeLists.txt");
    let s = fs.readFileSync(p, "utf8");
    s = s.replace(
        "-L/opt/freetype-2.14.1/build -lfreetype",
        "-L" + toolchain.freetypeLibDir.replace(/\\/g, "/") + " -lfreetype"
    );
    s = s.replace(
        "/opt/freetype-2.14.1/include",
        toolchain.freetypeIncludeDir.replace(/\\/g, "/")
    );
    // An -O link pulls in wasm-opt which some unpacked emsdk layouts cannot
    // resolve (bin\bin path); keep the link unoptimized — compile stays -O2.
    s = s.replace(
        'set(CMAKE_EXE_LINKER_FLAGS "${CMAKE_EXE_LINKER_FLAGS} -O2 -s INITIAL_MEMORY',
        'set(CMAKE_EXE_LINKER_FLAGS "${CMAKE_EXE_LINKER_FLAGS} -s INITIAL_MEMORY'
    );
    if (withWrap && !s.includes("--wrap=ui_init")) {
        s = s.replace(
            'set_target_properties(index PROPERTIES LINK_FLAGS "--shell-file ${PROJECT_SOURCE_DIR}/index.html")',
            'set_target_properties(index PROPERTIES LINK_FLAGS "--shell-file ${PROJECT_SOURCE_DIR}/index.html --wrap=ui_init")'
        );
    }
    fs.writeFileSync(p, s, "utf8");
}

export async function localSetupProject(
    projectInfo: ProjectInfo,
    toolchain: LocalToolchain,
    log: LogFunction
): Promise<void> {
    const startTime = Date.now();
    log("=== Step 1/3: Setup (local) ===");

    const workDir = localWorkDir(projectInfo);
    await cloneSimRepoOnce(workDir, projectInfo.lvglVersion, log);

    // version harness files (CMakeLists.txt / lv_conf.h / main.c)
    const versionDir = path.join(workDir, "versions", projectInfo.lvglVersion);
    if (!fs.existsSync(versionDir)) {
        throw new Error(
            "Simulator harness for LVGL " +
                projectInfo.lvglVersion +
                " not found"
        );
    }
    for (const f of ["CMakeLists.txt", "lv_conf.h", "main.c"]) {
        fs.copyFileSync(path.join(versionDir, f), path.join(workDir, f));
    }

    // project sources
    const srcDir = path.join(workDir, "src");
    fs.rmSync(srcDir, { recursive: true, force: true });
    copyDirSync(projectInfo.uiDir, srcDir);

    // figma2eez no-flow interactions: <stem>_interactions.c/.h next to the
    // project file — compiled in via the GLOB'd src dir + link-time wrap
    const interactionsC = fs
        .readdirSync(projectInfo.projectDir)
        .find(f => /^.+_interactions\.c$/.test(f));
    if (interactionsC) {
        const interactionsH = interactionsC.replace(/\.c$/, ".h");
        fs.copyFileSync(
            path.join(projectInfo.projectDir, interactionsC),
            path.join(srcDir, interactionsC)
        );
        if (fs.existsSync(path.join(projectInfo.projectDir, interactionsH))) {
            fs.copyFileSync(
                path.join(projectInfo.projectDir, interactionsH),
                path.join(srcDir, interactionsH)
            );
        }
        const stem = interactionsC.replace(/_interactions\.c$/, "");
        // main.c 直调注入（--wrap 在 emsdk 4.0.20 的 wasm-ld 上崩溃、
        // 6.x 上不稳定；直调是两条链都验证过的方案）
        const mainCPath = path.join(workDir, "main.c");
        let mainC = fs.readFileSync(mainCPath, "utf8");
        if (!mainC.includes(stem + "_interactions_init")) {
            mainC = mainC.replace(
                "    ui_init();",
                "    ui_init();\n" +
                "    {\n" +
                "        extern void " + stem + "_interactions_init(void);\n" +
                "        " + stem + "_interactions_init();\n" +
                "    }"
            );
            fs.writeFileSync(mainCPath, mainC, "utf8");
        }
        log("Interactions wired: " + interactionsC + " (main.c direct call)", "success");
    }

    patchLocalCMakeLists(workDir, toolchain, false);

    // Display dimensions must survive every reconfigure — inject them as
    // explicit definitions instead of relying on env vars crossing the shell
    const cmPath = path.join(workDir, "CMakeLists.txt");
    let cm = fs.readFileSync(cmPath, "utf8");
    const NL = String.fromCharCode(10);
    const dimDefs =
        "add_definitions(-DDISPLAY_WIDTH=" +
        projectInfo.displayWidth +
        ")" + NL + "add_definitions(-DDISPLAY_HEIGHT=" +
        projectInfo.displayHeight +
        ")" + NL;
    if (!cm.includes("-DDISPLAY_WIDTH=" + projectInfo.displayWidth)) {
        cm = cm.replace(
            /add_definitions\(-DEEZ_LVGL_SIMULATOR\)/,
            "add_definitions(-DEEZ_LVGL_SIMULATOR)" + NL +
            dimDefs
        );
    }
    // canvas CSS scale: fit the (possibly tiny) display into the window
    cm += NL + "# figma2eez: scale canvas to window";
    cm = cm.replace(
        /set_target_properties\(index PROPERTIES LINK_FLAGS "([^"]*)"\)/,
        (m0, flags) =>
            'set_target_properties(index PROPERTIES LINK_FLAGS "' +
            flags +
            ' --post-js=' +
            (workDir + "/canvas_fit.js").replace(/\\/g, "/") +
            '")'
    );
    fs.writeFileSync(cmPath, cm, "utf8");
    fs.writeFileSync(
        path.join(workDir, "canvas_fit.js"),
        "// figma2eez: SDL reads mouse in CSS px relative to the canvas —" + NL +
            "// CSS size MUST equal the attribute size (1:1) or hit-testing breaks" + NL +
            "(function() {" + NL +
            "  var apply = function() {" + NL +
            "    var c = document.getElementById('canvas');" + NL +
            "    if (!c) return;" + NL +
            "    if (c.style.width !== c.width + 'px') {" + NL +
            "      c.style.width = c.width + 'px';" + NL +
            "      c.style.height = c.height + 'px';" + NL +
            "    }" + NL +
            "  };" + NL +
            "  setInterval(apply, 300);" + NL +
            "  window.addEventListener('resize', apply);" + NL +
            "})();" + NL,
        "utf8"
    );

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log("Setup completed in " + duration + "s", "success");
}

export async function localBuildProject(
    projectInfo: ProjectInfo,
    toolchain: LocalToolchain,
    log: LogFunction
): Promise<void> {
    const startTime = Date.now();
    log("=== Step 2/3: Build (local Emscripten) ===");

    const workDir = localWorkDir(projectInfo);
    const buildDir = path.join(workDir, "build");
    fs.mkdirSync(buildDir, { recursive: true });

    const env: Record<string, string> = {
        DISPLAY_WIDTH: String(projectInfo.displayWidth),
        DISPLAY_HEIGHT: String(projectInfo.displayHeight),
        PATH: toolchain.emccDir + path.delimiter + (process.env.PATH || "")
    };
    if (projectInfo.encoderGroup) {
        env.ENCODER_GROUP = projectInfo.encoderGroup;
    }
    if (projectInfo.keyboardGroup) {
        env.KEYBOARD_GROUP = projectInfo.keyboardGroup;
    }

    const toolchainFile = path.join(
        toolchain.emccDir,
        "cmake",
        "Modules",
        "Platform",
        "Emscripten.cmake"
    );
    const result = await runCommand(
        quoteWindowsPath(toolchain.cmake),
        [
            "..",
            "-G",
            "Ninja",
            '-DCMAKE_TOOLCHAIN_FILE="' + toolchainFile + '"',
            '-DCMAKE_MAKE_PROGRAM="' + toolchain.ninja + '"'
        ],
        buildDir,
        env,
        log
    );
    if (!result.success) {
        throw new Error("Local cmake configure failed");
    }

    const buildResult = await runCommand(
        quoteWindowsPath(toolchain.ninja),
        [],
        buildDir,
        env,
        log
    );
    if (!buildResult.success) {
        throw new Error("Local build failed");
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log("Build completed in " + duration + "s", "success");
}

export async function localExtractBuild(
    outputPath: string,
    projectInfo: ProjectInfo,
    log: LogFunction
): Promise<void> {
    const startTime = Date.now();
    log("=== Step 3/3: Extract (local) ===");

    const buildDir = path.join(localWorkDir(projectInfo), "build");
    // 目录可能被外部进程占用（预览服务器/杀毒扫描）——删目录失败时
    // 退化为清空内容（index.* 每次全量覆盖，旧文件无残留风险）
    try {
        fs.rmSync(outputPath, { recursive: true, force: true });
    } catch (err) {
        // ignore
    }
    fs.mkdirSync(outputPath, { recursive: true });
    try {
        for (const f of fs.readdirSync(outputPath)) {
            fs.rmSync(path.join(outputPath, f), { force: true });
        }
    } catch (err) {
        // ignore
    }

    for (const f of ["index.html", "index.js", "index.wasm", "index.data"]) {
        const src = path.join(buildDir, f);
        if (fs.existsSync(src)) {
            fs.copyFileSync(src, path.join(outputPath, f));
        }
    }
    if (!fs.existsSync(path.join(outputPath, "index.html"))) {
        throw new Error("Build output not found (index.html missing)");
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log("Extraction completed in " + duration + "s", "success");
}
