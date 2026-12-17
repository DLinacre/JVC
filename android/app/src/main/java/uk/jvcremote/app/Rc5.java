package uk.jvcremote.app;

import java.util.ArrayList;
import java.util.List;

/**
 * Philips RC5 encoder - a straight port of lib/rc5.js (same frame, same timings).
 * 14 bits: S1 S2 T A4..A0 C5..C0, bi-phase, 889 us half-bits, 36 kHz carrier, 114 ms frame period.
 */
public final class Rc5 {
  public static final int CARRIER_HZ = 36000;
  static final int HALF_BIT_US = 889;
  static final int FRAME_PERIOD_US = 64 * 2 * HALF_BIT_US;

  private Rc5() {}

  static int[] frameBits(int address, int command, boolean toggle) {
    if (address < 0 || address > 31) throw new IllegalArgumentException("address must be 0..31");
    if (command < 0 || command > 127) throw new IllegalArgumentException("command must be 0..127");
    int[] bits = new int[14];
    bits[0] = 1;
    bits[1] = command < 64 ? 1 : 0; // field bit: 0 selects the extended (RC5x) command range
    bits[2] = toggle ? 1 : 0;
    for (int i = 0; i < 5; i++) bits[3 + i] = (address >> (4 - i)) & 1;
    for (int i = 0; i < 6; i++) bits[8 + i] = (command >> (5 - i)) & 1;
    return bits;
  }

  /**
   * Alternating mark/space durations in microseconds, starting with a mark, padded with the
   * inter-frame gap so that back-to-back calls repeat at the proper 114 ms period.
   */
  public static int[] pattern(int address, int command, boolean toggle) {
    int[] bits = frameBits(address, command, toggle);
    int[] levels = new int[28];
    for (int i = 0; i < 14; i++) {
      if (bits[i] == 1) { levels[2 * i] = 0; levels[2 * i + 1] = 1; } // "1" = space, mark
      else { levels[2 * i] = 1; levels[2 * i + 1] = 0; }              // "0" = mark, space
    }
    List<Integer> out = new ArrayList<>();
    int cur = levels[0];
    int run = 0;
    for (int lv : levels) {
      if (lv == cur) run += HALF_BIT_US;
      else { out.add(run); cur = lv; run = HALF_BIT_US; }
    }
    out.add(run);
    boolean leadingSpace = levels[0] == 0;
    if (leadingSpace) out.remove(0); // silence before the frame is not transmitted
    int used = 0;
    for (int d : out) used += d;
    int gap = FRAME_PERIOD_US - used - (leadingSpace ? HALF_BIT_US : 0);
    if (out.size() % 2 == 1) out.add(gap);                       // ends on a mark -> trailing space
    else out.set(out.size() - 1, out.get(out.size() - 1) + gap); // ends on a space -> extend it
    int[] arr = new int[out.size()];
    for (int i = 0; i < arr.length; i++) arr[i] = out.get(i);
    return arr;
  }
}
