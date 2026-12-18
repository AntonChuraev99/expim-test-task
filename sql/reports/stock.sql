-- Остатки по слоям FIFO на дату :as_of.
--
-- Слой — партия поступления или возвратный слой (годные единицы возврата, вернувшиеся на склад,
-- по исходной партии). Остаток слоя = его количество − штуки, списанные FIFO из него в продажи
-- с sale_date <= :as_of. Слой появляется в дату поступления или возврата: позже :as_of — ещё не существует.
-- FIFO списывает в продажу только слои с датой <= sale_date, поэтому все учтённые здесь
-- списания относятся к уже существующим на :as_of слоям.
--
-- Параметры: :as_of — 'YYYY-MM-DD'; :product_id — id товара или NULL.
-- Фильтр по маркетплейсу к остатку не применяется: склад общий.

WITH consumed AS (
  -- Списано из каждого слоя к дате :as_of. Слой определяется парой (receipt_id, return_id):
  -- return_id IS NULL — сама партия, иначе — возвратный слой этого возврата.
  -- Агрегация до JOIN со слоями — одна строка на слой.
  SELECT a.receipt_id,
         a.return_id,
         SUM(a.qty) AS qty
  FROM fifo_allocations a
  JOIN sales s ON s.id = a.sale_id
  WHERE s.sale_date <= :as_of
  GROUP BY a.receipt_id, a.return_id
),
layers AS (
  SELECT r.id            AS receipt_id,
         NULL            AS return_id,
         r.product_id    AS product_id,
         r.receipt_date  AS layer_date,
         r.receipt_date  AS receipt_date,
         NULL            AS return_date,
         r.unit_cost     AS unit_cost,
         r.qty           AS qty,
         0               AS layer_seq
  FROM receipts r
  WHERE r.receipt_date <= :as_of
  UNION ALL
  -- В fifo_return_layers одна строка на (возврат, партия) — UNIQUE, поэтому ключ слоя уникален.
  -- Порядок кусков внутри возврата — порядок FIFO (seq: последний списанный кусок первым).
  -- recalcFifo вставляет строки в порядке seq в пустую таблицу, поэтому l.id растёт вместе с seq.
  SELECT l.receipt_id,
         l.return_id,
         s.product_id,
         rt.return_date,
         r.receipt_date,
         rt.return_date,
         l.unit_cost,
         l.qty,
         l.id
  FROM fifo_return_layers l
  JOIN returns  rt ON rt.id = l.return_id
  JOIN sales    s  ON s.id  = rt.sale_id
  JOIN receipts r  ON r.id  = l.receipt_id
  WHERE rt.return_date <= :as_of
)
SELECT ly.receipt_id                  AS receipt_id,
       ly.return_id                   AS return_id,
       ly.product_id                  AS product_id,
       ly.receipt_date                AS receipt_date,
       ly.return_date                 AS return_date,
       ly.unit_cost                   AS unit_cost,
       ly.qty - COALESCE(c.qty, 0)    AS qty_left
FROM layers ly
LEFT JOIN consumed c ON c.receipt_id = ly.receipt_id AND c.return_id IS ly.return_id
WHERE (:product_id IS NULL OR ly.product_id = :product_id)
  AND ly.qty - COALESCE(c.qty, 0) > 0
-- Тот же порядок, что очередь FIFO (layerOrder в src/domain/fifo.ts): дата, вид, id партии/возврата, seq.
ORDER BY ly.product_id, ly.layer_date, ly.return_id IS NOT NULL, COALESCE(ly.return_id, ly.receipt_id), ly.layer_seq;
