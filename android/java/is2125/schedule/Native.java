package is2125.schedule;

/** Мост к Rust-ядру (libschedule_core.so): встроенный HTTP-сервер со сайтом. */
public final class Native {
    static {
        System.loadLibrary("schedule_core");
    }

    private Native() {}

    /** Поднимает локальный сервер и возвращает URL главной страницы. */
    public static native String startServer();
}
