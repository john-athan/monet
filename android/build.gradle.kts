// AGP brings its own, older Kotlin; this keeps the compiler at the version the app is written for.
buildscript {
    dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0") }
}

plugins {
    id("com.android.application") version "9.5.3" apply false
}
