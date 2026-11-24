package com.tuneforge.desktop;

import android.content.Context;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.NoRouteToHostException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.concurrent.TimeUnit;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.SSLException;

final class WhisperModelInstaller {
    private static final String DESCRIPTOR_PATH = "models/whisper.properties";
    private static volatile ModelAssetDescriptor ASSET;
    private static final ConcurrentHashMap<String, AtomicBoolean> CANCELLATIONS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, String> LAST_ERRORS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Integer> PROGRESS = new ConcurrentHashMap<>();
    private static final Object INSTALL_LOCK = new Object();
    private static final Object INSTALL_STATE_LOCK = new Object();
    private static boolean installInProgress = false;
    private static final long INSTALL_OVERHEAD_BYTES = 64L * 1024L * 1024L;

    private WhisperModelInstaller() {}

    private static synchronized void loadDescriptor(Context context) {
        if (ASSET != null) return;
        Properties properties = new Properties();
        try (InputStream input = context.getAssets().open(DESCRIPTOR_PATH)) {
            properties.load(input);
            String revision = properties.getProperty("revision", "");
            String fileName = properties.getProperty("fileName", "");
            String url = properties.getProperty("url", "");
            String digest = properties.getProperty("sha256", "");
            long size = Long.parseLong(properties.getProperty("size", ""));
            String upstream = "https://huggingface.co/ggerganov/whisper.cpp/resolve/"
                + revision + "/" + fileName;
            String mirror = "https://huggingface.co/grazzolini/tuneforge-models/resolve/"
                + revision + "/whisper/" + fileName;
            if (properties.size() != 5 || !revision.matches("[a-f0-9]{40}")
                    || !"ggml-large-v3-turbo.bin".equals(fileName) || size <= 0
                    || !digest.matches("[a-f0-9]{64}") || !(url.equals(upstream) || url.equals(mirror))) {
                throw new IllegalArgumentException("Invalid Whisper model descriptor");
            }
            ASSET = new ModelAssetDescriptor(
                "whisper", revision, fileName, "models/whisper/" + fileName, url, size, digest);
        } catch (IOException | IllegalArgumentException error) {
            throw new IllegalStateException("WHISPER_MODEL_SOURCE_INVALID", error);
        }
    }

    static String status(Context context) {
        try {
            loadDescriptor(context);
            File model = modelFile(context);
            File targetRoot = model.getParentFile();
            File familyRoot = targetRoot == null ? null : targetRoot.getParentFile();
            synchronized (INSTALL_STATE_LOCK) {
                if (!installInProgress && familyRoot != null && familyRoot.isDirectory()) {
                    recoverInterruptedInstall(familyRoot, targetRoot, model);
                }
            }
            if (!model.exists()) return "download-required";
            return verifyCached(model) ? "ready" : "corrupt";
        } catch (Exception ignored) { return "unavailable"; }
    }

    static String prepare(Context context, String jobId) {
        if (jobId == null || jobId.isEmpty()) throw new IllegalArgumentException("WHISPER_JOB_ID_INVALID");
        AtomicBoolean cancellation = CANCELLATIONS.computeIfAbsent(jobId, ignored -> new AtomicBoolean(false));
        LAST_ERRORS.remove(jobId);
        PROGRESS.put(jobId, 0);
        try {
            loadDescriptor(context);
            synchronized (INSTALL_LOCK) {
                synchronized (INSTALL_STATE_LOCK) { installInProgress = true; }
                try {
                    if (cancellation.get()) throw new IllegalStateException("WHISPER_CANCELLED");
                    String model = prepareLocked(context, cancellation, jobId);
                    PROGRESS.put(jobId, 200);
                    return model;
                } finally {
                    synchronized (INSTALL_STATE_LOCK) { installInProgress = false; }
                }
            }
        } catch (Exception error) {
            String code = error.getMessage();
            LAST_ERRORS.put(jobId,
                code != null && code.startsWith("WHISPER_")
                    ? code
                    : "WHISPER_MODEL_SETUP_FAILED");
            return "";
        } finally { CANCELLATIONS.remove(jobId, cancellation); }
    }

    static int progress(String jobId) {
        return PROGRESS.getOrDefault(jobId, -1);
    }

    static void clearProgress(String jobId) {
        PROGRESS.remove(jobId);
    }

    private static String prepareLocked(Context context, AtomicBoolean cancellation, String jobId)
            throws Exception {
            File destination = modelFile(context);
            File targetRoot = destination.getParentFile();
            File familyRoot = targetRoot == null ? null : targetRoot.getParentFile();
            if (familyRoot == null || (!familyRoot.isDirectory() && !familyRoot.mkdirs())) {
                throw new IllegalStateException("WHISPER_MODEL_STORAGE_UNAVAILABLE");
            }
            if (verifyCached(destination)) return destination.getAbsolutePath();
            recoverInterruptedInstall(familyRoot, targetRoot, destination);
            if (verifyCached(destination)) return destination.getAbsolutePath();
            long requiredSpace = ASSET.size + INSTALL_OVERHEAD_BYTES;
            long usableSpace = familyRoot.getUsableSpace();
            if (usableSpace < requiredSpace) {
                throw new IllegalStateException(
                    "WHISPER_MODEL_STORAGE_INSUFFICIENT:" + (requiredSpace - usableSpace));
            }
            String identity = UUID.randomUUID().toString();
            File stagingRoot = new File(familyRoot, "." + ASSET.sha256 + "." + identity + ".staging");
            File backupRoot = new File(familyRoot, "." + ASSET.sha256 + "." + identity + ".backup");
            if (!stagingRoot.mkdir()) throw new IllegalStateException("WHISPER_MODEL_STAGING_UNAVAILABLE");
            File temporary = new File(stagingRoot, ASSET.fileName);
            try {
                acquire(context, temporary, cancellation, jobId);
                if (!verifyForInstall(temporary, cancellation, jobId, 100, 50)) {
                    throw new IllegalStateException("WHISPER_MODEL_INTEGRITY_FAILED");
                }
                if (cancellation.get()) throw new IllegalStateException("WHISPER_CANCELLED");
                synchronized (InferenceLock.LOCK) {
                    boolean backedUp = false;
                    if (targetRoot.exists()) {
                        if (!targetRoot.renameTo(backupRoot)) throw new IllegalStateException("WHISPER_MODEL_REPLACE_FAILED");
                        backedUp = true;
                    }
                    if (!stagingRoot.renameTo(targetRoot)) {
                        if (backedUp) backupRoot.renameTo(targetRoot);
                        throw new IllegalStateException("WHISPER_MODEL_REPLACE_FAILED");
                    }
                    PROGRESS.put(jobId, 150);
                    if (!verify(destination)) {
                        deleteRecursively(targetRoot);
                        if (backedUp) backupRoot.renameTo(targetRoot);
                        throw new IllegalStateException("WHISPER_MODEL_INTEGRITY_FAILED");
                    }
                    PROGRESS.put(jobId, 199);
                    deleteRecursively(backupRoot);
                }
            } finally { deleteRecursively(stagingRoot); }
            return destination.getAbsolutePath();
    }

    private static void recoverInterruptedInstall(File familyRoot, File targetRoot, File destination)
            throws Exception {
        File[] entries = familyRoot.listFiles();
        if (entries == null) return;
        File verifiedBackup = null;
        for (File entry : entries) {
            String name = entry.getName();
            if (name.startsWith("." + ASSET.sha256 + ".") && name.endsWith(".staging")) {
                deleteRecursively(entry);
            } else if (name.startsWith("." + ASSET.sha256 + ".") && name.endsWith(".backup")) {
                File candidate = new File(entry, ASSET.fileName);
                if (verifiedBackup == null && verify(candidate)) verifiedBackup = entry;
                else deleteRecursively(entry);
            }
        }
        if (verifiedBackup != null && !verify(destination)) {
            deleteRecursively(targetRoot);
            if (!verifiedBackup.renameTo(targetRoot)) {
                throw new IllegalStateException("WHISPER_MODEL_RECOVERY_FAILED");
            }
        } else if (verifiedBackup != null) {
            deleteRecursively(verifiedBackup);
        }
    }

    static void cancel(String jobId) {
        if (jobId != null && !jobId.isEmpty()) {
            CANCELLATIONS.computeIfAbsent(jobId, ignored -> new AtomicBoolean(false)).set(true);
        }
    }

    static String takeError(String jobId) {
        String code = LAST_ERRORS.remove(jobId);
        return code == null ? "WHISPER_MODEL_DOWNLOAD_FAILED" : code;
    }

    private static void acquire(
            Context context, File destination, AtomicBoolean cancellation, String jobId)
            throws Exception {
        try (InputStream input = context.getAssets().open(ASSET.bundlePath)) {
            copy(input, destination, cancellation, jobId);
            return;
        } catch (java.io.FileNotFoundException ignored) {}
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(ASSET.url).openConnection();
            connection.setConnectTimeout(30000);
            connection.setReadTimeout(60000);
            connection.setRequestProperty("User-Agent", "TuneForge/1");
            connection.setInstanceFollowRedirects(true);
            int response = connection.getResponseCode();
            if (response < 200 || response >= 300) {
                throw new IllegalStateException("WHISPER_MODEL_DOWNLOAD_HTTP_" + response);
            }
            try (InputStream input = connection.getInputStream()) {
                copy(input, destination, cancellation, jobId);
            }
        } catch (SourceReadException error) {
            throw downloadFailure(error.source);
        } catch (IOException error) {
            throw downloadFailure(error);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static void copy(
            InputStream input, File destination, AtomicBoolean cancellation, String jobId)
            throws Exception {
        byte[] buffer = new byte[1024 * 1024];
        long total = 0;
        long deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(30);
        try (FileOutputStream output = new FileOutputStream(destination, false)) {
            while (true) {
                if (cancellation.get()) throw new IllegalStateException("WHISPER_CANCELLED");
                if (System.nanoTime() >= deadline) {
                    throw new IllegalStateException("WHISPER_MODEL_NETWORK_TIMEOUT");
                }
                int count;
                try {
                    count = input.read(buffer);
                } catch (IOException error) {
                    throw new SourceReadException(error);
                }
                if (count == -1) break;
                if (cancellation.get()) throw new IllegalStateException("WHISPER_CANCELLED");
                total += count;
                if (total > ASSET.size) throw new IllegalStateException("WHISPER_MODEL_SIZE_INVALID");
                output.write(buffer, 0, count);
                PROGRESS.put(jobId, (int) Math.min(99L, total * 100L / ASSET.size));
            }
            output.getFD().sync();
        } catch (IOException error) {
            throw new IllegalStateException("WHISPER_MODEL_STORAGE_UNAVAILABLE", error);
        }
        if (total != ASSET.size) throw new IllegalStateException("WHISPER_MODEL_SIZE_INVALID");
    }

    private static IllegalStateException downloadFailure(IOException error) {
        if (error instanceof SocketTimeoutException) {
            return new IllegalStateException("WHISPER_MODEL_NETWORK_TIMEOUT", error);
        }
        if (error instanceof UnknownHostException
                || error instanceof ConnectException
                || error instanceof NoRouteToHostException) {
            return new IllegalStateException("WHISPER_MODEL_NETWORK_UNAVAILABLE", error);
        }
        if (error instanceof SSLException) {
            return new IllegalStateException("WHISPER_MODEL_NETWORK_TLS_FAILED", error);
        }
        return new IllegalStateException("WHISPER_MODEL_DOWNLOAD_FAILED", error);
    }

    private static final class SourceReadException extends Exception {
        final IOException source;

        SourceReadException(IOException source) {
            super(source);
            this.source = source;
        }
    }

    private static boolean verify(File file) throws Exception {
        if (Files.isSymbolicLink(file.toPath()) || !file.isFile() || file.length() != ASSET.size) return false;
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[1024 * 1024];
        try (InputStream input = new FileInputStream(file)) {
            int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        StringBuilder actual = new StringBuilder(64);
        for (byte value : digest.digest()) actual.append(String.format("%02x", value & 0xff));
        return ASSET.sha256.equals(actual.toString());
    }

    private static boolean verifyForInstall(
            File file, AtomicBoolean cancellation, String jobId, int base, int span)
            throws Exception {
        if (Files.isSymbolicLink(file.toPath()) || !file.isFile() || file.length() != ASSET.size) return false;
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[1024 * 1024];
        long total = 0;
        try (InputStream input = new FileInputStream(file)) {
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (cancellation.get()) throw new IllegalStateException("WHISPER_CANCELLED");
                digest.update(buffer, 0, count);
                total += count;
                PROGRESS.put(jobId, base + (int) Math.min(span, total * span / ASSET.size));
            }
        }
        StringBuilder actual = new StringBuilder(64);
        for (byte value : digest.digest()) actual.append(String.format("%02x", value & 0xff));
        return ASSET.sha256.equals(actual.toString());
    }

    private static boolean verifyCached(File file) throws Exception {
        return ASSET.verification.verify(file, () -> verify(file));
    }

    private static File modelFile(Context context) {
        return ASSET.cachedFile(context.getFilesDir());
    }

    private static void deleteRecursively(File file) {
        File[] children = Files.isSymbolicLink(file.toPath()) ? null : file.listFiles();
        if (children != null) for (File child : children) deleteRecursively(child);
        file.delete();
    }
}
