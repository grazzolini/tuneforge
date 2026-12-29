use super::AudioPlatform;
use tauri::tao::platform::android::prelude::main_android_context;

const ANDROID_CONTEXT_UNAVAILABLE: &str =
    "Native Android audio is unavailable because its audio context could not be initialized.";

pub fn current_platform() -> AudioPlatform {
    // Tao owns the process-wide NDK context and initializes it in Activity.onCreate.
    let available = main_android_context().is_some_and(|context| {
        !context.java_vm.is_null() && !context.context_jobject.is_null()
    });
    AudioPlatform {
        name: "android",
        backend: "android-aaudio",
        native_playback_supported: available,
        availability_reason: (!available).then_some(ANDROID_CONTEXT_UNAVAILABLE),
        mic_capture_supported: available,
        mic_monitoring_supported: false,
        system_input_volume_supported: false,
    }
}
