plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.jarvis.mobileagent"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.jarvis.mobileagent"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }

    signingConfigs {
        getByName("debug") {
            val envPath = System.getenv("ANDROID_KEYSTORE_PATH")
                ?: "${System.getProperty("user.home")}/.jarvis/android-debug.keystore"
            val envPass = System.getenv("ANDROID_KEYSTORE_PASS")
                ?: runCatching {
                    java.io.File("${System.getProperty("user.home")}/.jarvis/android-keystore-pass")
                        .takeIf { it.exists() }?.readText()?.trim()
                }.getOrNull()
            val ksFile = file(envPath)
            if (ksFile.exists() && !envPass.isNullOrBlank()) {
                storeFile = ksFile
                storePassword = envPass
                keyAlias = "androiddebugkey"
                keyPassword = envPass
            }
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
}
