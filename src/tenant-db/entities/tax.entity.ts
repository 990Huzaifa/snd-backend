import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum TaxType {
  SALES_TAX = 'SALES_TAX',
  FURTHER_TAX = 'FURTHER_TAX',
  EXTRA_TAX = 'EXTRA_TAX',
  WITHHOLDING_TAX = 'WITHHOLDING_TAX',
  ADVANCE_TAX = 'ADVANCE_TAX',
  GST = 'GST',
  OTHER = 'OTHER',
}

@Entity('taxes')
export class Tax {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'enum', enum: TaxType })
  type: TaxType;

  /** Tax value in percentage, e.g. 18.00 for 18%. */
  @Column({ type: 'decimal', precision: 5, scale: 2 })
  value: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
