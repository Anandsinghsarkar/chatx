# ChatX release proguard rules (WebView JS bridge, Native UI, Firebase, CameraX, MLKit, OkHttp)
-keep class com.anand.chatx.** { *; }
-keepclassmembers class com.anand.chatx.MainActivity$ChatXNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface,Annotation,Signature,InnerClasses,EnclosingMethod

# CameraX & Guava ListenableFuture
-dontwarn com.google.errorprone.annotations.**
-dontwarn javax.annotation.**
-dontwarn org.codehaus.mojo.animal_sniffer.**

# OkHttp
-dontwarn okhttp3.**
-dontwarn okio.**
