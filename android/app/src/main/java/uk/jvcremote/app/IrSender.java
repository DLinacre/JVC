package uk.jvcremote.app;

import android.content.Context;
import android.hardware.ConsumerIrManager;
import android.os.SystemClock;

/** Sends RC5 frames through the phone's own infrared blaster (Xiaomi / POCO / Redmi / Huawei / Honor...). */
public final class IrSender {
  private final ConsumerIrManager mgr;
  private int toggle = 0;
  private int lastCommand = -1;
  private long lastAt = 0;

  public IrSender(Context ctx) {
    ConsumerIrManager m = null;
    try {
      m = (ConsumerIrManager) ctx.getSystemService(Context.CONSUMER_IR_SERVICE);
    } catch (Throwable ignored) {
      /* no IR service on this device */
    }
    mgr = m;
  }

  public boolean available() {
    try {
      return mgr != null && mgr.hasIrEmitter();
    } catch (Throwable t) {
      return false;
    }
  }

  /**
   * Transmit one frame. The toggle bit flips on every new press and stays put while a key is held
   * (repeat=true within 600 ms of the previous frame of the same command).
   */
  public synchronized int send(int address, int command, boolean repeat) {
    if (!available()) throw new IllegalStateException("This phone has no infrared blaster");
    long now = SystemClock.elapsedRealtime();
    boolean held = repeat && lastCommand == command && now - lastAt < 600;
    if (!held) toggle ^= 1;
    lastCommand = command;
    lastAt = now;
    mgr.transmit(Rc5.CARRIER_HZ, Rc5.pattern(address, command, toggle == 1));
    return toggle;
  }
}
